import { readFile } from 'node:fs/promises';
import { describe, expect, it } from 'vitest';
import { parse } from 'yaml';

describe('continuous integration', () => {
  it('guards the exact release pull request job to the main ref', async () => {
    const source = await readFile(new URL('../../.github/workflows/release-pr.yml', import.meta.url), 'utf8');
    const workflow = parse(source);

    expect(Object.keys(workflow).sort()).toEqual(['concurrency', 'jobs', 'name', 'on', 'permissions']);
    expect(workflow.on).toEqual({
      push: { branches: ['main'] },
      workflow_dispatch: null,
    });
    expect(workflow.jobs).toEqual({
      version: {
        name: 'version',
        if: "github.ref == 'refs/heads/main'",
        'runs-on': 'ubuntu-latest',
        steps: [
          { uses: 'actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1' },
          {
            uses: 'actions/setup-node@8fccf151e3ba8038c300f83b40c8fd1e94f9c5ce',
            with: { 'node-version': 24 },
          },
          { run: 'npm install --global npm@11.19.0' },
          { run: 'npm ci' },
          { run: 'node scripts/prepare-changesets-action.mjs' },
          {
            uses: 'changesets/action@ae32849d5ba541f9ae29e40e22a623bc13562f51',
            with: {
              'version-script': 'npm run release:version',
              'pr-title': 'chore: version packages',
              'commit-message': 'chore: version packages',
              'github-token': '${{ secrets.GITHUB_TOKEN }}',
            },
          },
        ],
      },
    });
  });

  it('serializes release pull request updates without cancelling active runs', async () => {
    const source = await readFile(new URL('../../.github/workflows/release-pr.yml', import.meta.url), 'utf8');
    const workflow = parse(source);

    expect(workflow.concurrency).toEqual({
      group: 'release-pr',
      'cancel-in-progress': false,
    });
  });

  it('stages only the verified artifact with the exact npm toolchain', async () => {
    const source = await readFile(new URL('../../.github/workflows/stage-release.yml', import.meta.url), 'utf8');
    const workflow = parse(source);

    expect(Object.keys(workflow).sort()).toEqual(['concurrency', 'jobs', 'name', 'on']);
    expect(workflow.jobs).toEqual({
      stage: {
        name: 'stage',
        if: "github.ref == 'refs/heads/main'",
        'runs-on': 'ubuntu-latest',
        environment: 'npm',
        permissions: {
          contents: 'read',
          'id-token': 'write',
        },
        steps: [
          {
            uses: 'actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1',
            with: { 'fetch-depth': 0 },
          },
          {
            run: 'git fetch --no-tags origin 41c0714bca3ec09470e25efde0f30b6bc96cc0ac 92f720211a04563bd4216b90e52b9a7a230c048b',
          },
          {
            uses: 'actions/setup-node@8fccf151e3ba8038c300f83b40c8fd1e94f9c5ce',
            with: {
              'node-version': 24,
              'package-manager-cache': false,
              'registry-url': 'https://registry.npmjs.org',
            },
          },
          { run: 'npm install --global npm@11.19.0' },
          { run: 'npm ci' },
          { run: 'npm run verify' },
          { run: 'npm audit --audit-level=high' },
          { run: 'node scripts/release-artifact.mjs --verify-current-main' },
          {
            id: 'release',
            run: 'npm run release:prepare -- --github-output "$GITHUB_OUTPUT"',
          },
          {
            uses: 'actions/upload-artifact@cf430e030ddbb5b0abf93d22962f4752f3646cd9',
            with: {
              name: 'npm-release',
              path: '${{ steps.release.outputs.tarball }}\nrelease-artifact.json\n',
              'if-no-files-found': 'error',
            },
          },
          { run: 'npm run release:verify' },
          { run: 'node scripts/release-artifact.mjs --verify-current-main' },
          {
            name: 'Stage ${{ steps.release.outputs.name }}@${{ steps.release.outputs.version }} (${{ steps.release.outputs.integrity }})',
            run: 'npm stage publish "./${{ steps.release.outputs.tarball }}" --access public --tag latest',
          },
        ],
      },
    });
  });

  it('defines stable, least-privilege required jobs on Node 24', async () => {
    const workflow = await readFile(new URL('../../.github/workflows/ci.yml', import.meta.url), 'utf8');

    for (const job of ['quality:', 'test:', 'package:', 'dependency-review:']) {
      expect(workflow).toContain(job);
    }
    expect(workflow).toContain('node-version: 24');
    expect(workflow).toContain('npm ci');
    expect(workflow).toContain('contents: read');
    expect(workflow).not.toContain('contents: write');
  });

  it('installs the packageManager npm version before every CI job that regenerates evidence', async () => {
    const source = await readFile(new URL('../../.github/workflows/ci.yml', import.meta.url), 'utf8');
    const workflow = parse(source);

    for (const jobName of ['quality', 'test', 'package', 'benchmark', 'website']) {
      const steps = workflow.jobs[jobName].steps as readonly { readonly run?: string }[];
      const installIndex = steps.findIndex(step => step.run === 'npm install --global npm@11.19.0');
      const ciIndex = steps.findIndex(step => step.run === 'npm ci');
      expect(installIndex, jobName).toBeGreaterThanOrEqual(0);
      expect(installIndex, jobName).toBeLessThan(ciIndex);
    }
  });

  it('runs the complete website gate with pinned actions and the exact Node/npm toolchain', async () => {
    const source = await readFile(new URL('../../.github/workflows/ci.yml', import.meta.url), 'utf8');
    const workflow = parse(source);

    expect(workflow.jobs.website).toEqual({
      name: 'website',
      'runs-on': "${{ vars.NIPE_OSS_CI_RUNNER || 'ubuntu-latest' }}",
      steps: [
        { uses: 'actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1' },
        {
          uses: 'actions/setup-node@8fccf151e3ba8038c300f83b40c8fd1e94f9c5ce',
          with: { 'node-version': 24, cache: 'npm' },
        },
        { run: 'npm install --global npm@11.19.0' },
        { run: 'npm ci' },
        { run: 'npx playwright install --with-deps chromium' },
        { run: 'npm run verify:website' },
      ],
    });
  });

  it('checks out complete Git history in the job that runs historical evidence contracts', async () => {
    const source = await readFile(new URL('../../.github/workflows/ci.yml', import.meta.url), 'utf8');
    const workflow = parse(source);
    const testJob = workflow.jobs.test;

    expect(testJob.steps).toContainEqual({ run: 'npm run test:coverage' });
    expect(testJob.steps).toContainEqual({
      run: 'git fetch --no-tags origin 41c0714bca3ec09470e25efde0f30b6bc96cc0ac 92f720211a04563bd4216b90e52b9a7a230c048b',
    });
    expect(
      testJob.steps.filter(
        (step: { uses?: string }) => step.uses === 'actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1',
      ),
    ).toEqual([
      {
        uses: 'actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1',
        with: { 'fetch-depth': 0 },
      },
    ]);
  });

  it('records the non-thresholded architecture benchmark as a retained CI artifact', async () => {
    const source = await readFile(new URL('../../.github/workflows/ci.yml', import.meta.url), 'utf8');
    const workflow = parse(source);

    expect(workflow.jobs.benchmark).toEqual({
      name: 'architecture benchmark',
      'runs-on': "${{ vars.NIPE_OSS_CI_RUNNER || 'ubuntu-latest' }}",
      steps: [
        { uses: 'actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1' },
        {
          uses: 'actions/setup-node@8fccf151e3ba8038c300f83b40c8fd1e94f9c5ce',
          with: { 'node-version': 24, cache: 'npm' },
        },
        { run: 'npm install --global npm@11.19.0' },
        { run: 'npm ci' },
        { run: 'npm run build' },
        { run: 'npm run benchmark:architecture -- --json architecture-benchmark.json' },
        {
          uses: 'actions/upload-artifact@cf430e030ddbb5b0abf93d22962f4752f3646cd9',
          with: {
            name: 'architecture-benchmark',
            path: 'architecture-benchmark.json',
            'if-no-files-found': 'error',
          },
        },
      ],
    });
  });
});
