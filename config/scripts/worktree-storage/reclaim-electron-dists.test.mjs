import { lstat, mkdir, mkdtemp, readFile, rm, symlink, utimes, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it } from 'vitest'
import { runProcess } from '@orca/process-host'
import { makeTreeReadOnly } from '../artifact-storage/reflink-copy/space-sharing-copy.mjs'
import { reclaimElectronDists } from './reclaim-electron-dists.mjs'

const roots = []
afterEach(async () => {
  for (const root of roots.splice(0)) {
    await rm(root, { recursive: true, force: true })
  }
})

async function createRepoFixture() {
  const root = await mkdtemp(join(tmpdir(), 'orca-electron-cache-prune-'))
  roots.push(root)
  const mainRepo = join(root, 'main')
  const sibling = join(root, 'sibling')
  await mkdir(mainRepo)
  const git = async (...args) => {
    const result = await runProcess({
      program: 'git',
      args: [
        '-C',
        mainRepo,
        '-c',
        'user.name=Test',
        '-c',
        'user.email=test@example.invalid',
        '-c',
        'commit.gpgsign=false',
        ...args
      ],
      env: {
        ...process.env,
        GIT_CONFIG_GLOBAL: join(root, 'no-global-config'),
        GIT_CONFIG_NOSYSTEM: '1'
      },
      timeoutMs: 10_000,
      terminationBarrier: true
    })
    expect(result.code, result.stderr).toBe(0)
  }
  await git('init', '--quiet')
  await writeFile(join(mainRepo, 'README.md'), 'fixture\n')
  await git('add', '.')
  await git('commit', '--quiet', '-m', 'init')
  await git('worktree', 'add', '--quiet', '--detach', sibling)
  const cacheRoot = join(mainRepo, '.git', 'orca-cache', 'electron')
  await mkdir(cacheRoot, { recursive: true })
  return { root, mainRepo, sibling, cacheRoot }
}

async function seedCacheEntry(cacheRoot, name, ageDays, { readOnly = true } = {}) {
  const dir = join(cacheRoot, name)
  await mkdir(join(dir, 'nested'), { recursive: true })
  await writeFile(join(dir, 'version'), `${name.split('-')[0]}\n`)
  await writeFile(join(dir, 'nested', 'payload.bin'), 'electron-bytes')
  if (readOnly) {
    makeTreeReadOnly(dir)
  }
  const time = new Date(Date.now() - ageDays * 24 * 60 * 60 * 1000)
  await utimes(dir, time, time)
  return dir
}

it('prunes unused old shared Electron cache entries and dead staging dirs while protecting referenced and recent ones', async () => {
  const { root, mainRepo, sibling, cacheRoot } = await createRepoFixture()
  // Main checkout references 45.6.1 via installed package.json (and will be passed as excludeWorktree).
  await mkdir(join(mainRepo, 'node_modules', 'electron'), { recursive: true })
  await writeFile(
    join(mainRepo, 'node_modules', 'electron', 'package.json'),
    JSON.stringify({ name: 'electron', version: '45.6.1' })
  )
  // Sibling references 43.8.7-darwin-arm64 via shared-dist marker.
  await mkdir(join(sibling, 'node_modules', 'electron'), { recursive: true })
  await writeFile(
    join(sibling, 'node_modules', 'electron', '.orca-shared-dist'),
    '43.8.7-darwin-arm64'
  )

  const keepExcluded = await seedCacheEntry(cacheRoot, '45.6.1-darwin-arm64', 40)
  const keepMarker = await seedCacheEntry(cacheRoot, '43.8.7-darwin-arm64', 40)
  const keepRecent = await seedCacheEntry(cacheRoot, '44.0.0-darwin-arm64', 2)
  const pruneOld = await seedCacheEntry(cacheRoot, '43.1.0-darwin-arm64', 40)
  const pruneOtherPlatform = await seedCacheEntry(cacheRoot, '41.5.0-linux-x64', 40)
  const keepLiveStaging = await seedCacheEntry(
    cacheRoot,
    '45.6.1-darwin-arm64.staging-12345-11111111-1111-4111-8111-111111111111',
    2
  )
  const pruneDeadStaging = await seedCacheEntry(
    cacheRoot,
    '43.1.0-darwin-arm64.staging-999999-22222222-2222-4222-8222-222222222222',
    2
  )
  const keepUnknown = await seedCacheEntry(cacheRoot, 'custom-user-folder', 90, { readOnly: false })
  const externalTarget = join(root, 'external-dir')
  await mkdir(externalTarget)
  await writeFile(join(externalTarget, 'keep.txt'), 'do not follow')
  const symlinkEntry = join(cacheRoot, '42.0.0-darwin-arm64')
  await symlink(externalTarget, symlinkEntry, process.platform === 'win32' ? 'junction' : 'dir')

  const isAlive = (pid) => pid === 12345
  const preview = await reclaimElectronDists({
    repoRoot: mainRepo,
    excludeWorktree: mainRepo,
    apply: false,
    isAlive,
    report: () => {},
    warn: () => {}
  })
  expect(preview.pruned.removed).toBe(3)
  expect(await readFile(join(pruneOld, 'nested', 'payload.bin'), 'utf8')).toBe('electron-bytes')

  const applied = await reclaimElectronDists({
    repoRoot: mainRepo,
    excludeWorktree: mainRepo,
    apply: true,
    isAlive,
    report: () => {},
    warn: () => {}
  })
  expect(applied.pruned.removed).toBe(3)
  await expect(lstat(pruneOld)).rejects.toMatchObject({ code: 'ENOENT' })
  await expect(lstat(pruneOtherPlatform)).rejects.toMatchObject({ code: 'ENOENT' })
  await expect(lstat(pruneDeadStaging)).rejects.toMatchObject({ code: 'ENOENT' })

  expect((await lstat(keepExcluded)).isDirectory()).toBe(true)
  expect((await lstat(keepMarker)).isDirectory()).toBe(true)
  expect((await lstat(keepRecent)).isDirectory()).toBe(true)
  expect((await lstat(keepLiveStaging)).isDirectory()).toBe(true)
  expect((await lstat(keepUnknown)).isDirectory()).toBe(true)
  expect(await readFile(join(externalTarget, 'keep.txt'), 'utf8')).toBe('do not follow')
})

it('fails closed and retains versioned cache entries when a live worktree electron metadata file is unreadable', async () => {
  const { mainRepo, sibling, cacheRoot } = await createRepoFixture()
  await mkdir(join(sibling, 'node_modules', 'electron'), { recursive: true })
  await writeFile(join(sibling, 'node_modules', 'electron', 'package.json'), '{not-json')
  const oldEntry = await seedCacheEntry(cacheRoot, '43.1.0-darwin-arm64', 40)

  const applied = await reclaimElectronDists({
    repoRoot: mainRepo,
    apply: true,
    report: () => {},
    warn: () => {}
  })
  expect(applied.pruned.removed).toBe(0)
  expect((await lstat(oldEntry)).isDirectory()).toBe(true)
})
