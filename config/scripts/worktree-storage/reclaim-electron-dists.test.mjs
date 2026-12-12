import {
  link,
  lstat,
  mkdir,
  mkdtemp,
  readFile,
  rename,
  rm,
  symlink,
  utimes,
  writeFile
} from 'node:fs/promises'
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

it('prunes unused old Electron cache entries and dead staging dirs while protecting referenced, recent, non-semver, and symlinked entries', async () => {
  const { root, mainRepo, sibling, cacheRoot } = await createRepoFixture()
  await mkdir(join(mainRepo, 'node_modules', 'electron'), { recursive: true })
  await writeFile(
    join(mainRepo, 'node_modules', 'electron', 'package.json'),
    JSON.stringify({ name: 'electron', version: '45.6.1' })
  )
  await mkdir(join(sibling, 'node_modules', 'electron'), { recursive: true })
  await writeFile(
    join(sibling, 'node_modules', 'electron', '.orca-shared-dist'),
    '43.8.7-darwin-arm64'
  )

  const keepExcluded = await seedCacheEntry(cacheRoot, '45.6.1-darwin-arm64', 40)
  const keepMarker = await seedCacheEntry(cacheRoot, '43.8.7-darwin-arm64', 40)
  const keepRecent = await seedCacheEntry(cacheRoot, '44.0.0-darwin-arm64', 2)
  const pruneOld = await seedCacheEntry(cacheRoot, '43.1.0-darwin-arm64', 40)
  const pruneMas = await seedCacheEntry(cacheRoot, '41.5.0-mas-arm64', 40)
  const keepNonSemver = await seedCacheEntry(cacheRoot, 'backup-linux-x64', 90, { readOnly: false })
  const keepZeroPidStaging = await seedCacheEntry(
    cacheRoot,
    '43.1.0-darwin-arm64.staging-0-22222222-2222-4222-8222-222222222222',
    2,
    { readOnly: false }
  )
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
  await expect(lstat(pruneMas)).rejects.toMatchObject({ code: 'ENOENT' })
  await expect(lstat(pruneDeadStaging)).rejects.toMatchObject({ code: 'ENOENT' })

  expect((await lstat(keepExcluded)).isDirectory()).toBe(true)
  expect((await lstat(keepMarker)).isDirectory()).toBe(true)
  expect((await lstat(keepRecent)).isDirectory()).toBe(true)
  expect((await lstat(keepNonSemver)).isDirectory()).toBe(true)
  expect((await lstat(keepZeroPidStaging)).isDirectory()).toBe(true)
  expect((await lstat(keepLiveStaging)).isDirectory()).toBe(true)
  expect(await readFile(join(externalTarget, 'keep.txt'), 'utf8')).toBe('do not follow')
})

it('protects symlinked parents, symlinked worktree references, multiply-linked Windows trees, racing publishes, and invalid options', async () => {
  const { root, mainRepo, sibling, cacheRoot } = await createRepoFixture()
  const oldEntry = await seedCacheEntry(cacheRoot, '43.1.0-darwin-arm64', 40)

  // Reject invalid minAgeDays before touching an eligible worktree even with apply: true.
  await mkdir(join(sibling, 'node_modules', 'electron', 'dist'), { recursive: true })
  await writeFile(
    join(sibling, 'node_modules', 'electron', 'package.json'),
    JSON.stringify({ name: 'electron', version: '45.6.1' })
  )
  await expect(
    reclaimElectronDists({
      repoRoot: mainRepo,
      apply: true,
      minAgeDays: Number.NaN,
      report: () => {}
    })
  ).rejects.toThrow('--min-age-days')
  await rm(join(sibling, 'node_modules'), { recursive: true, force: true })

  // Reject missing excludeWorktree rather than silently skipping exclusion.
  await expect(
    reclaimElectronDists({
      repoRoot: mainRepo,
      excludeWorktree: join(root, 'missing-wt'),
      report: () => {}
    })
  ).rejects.toThrow()

  // Preserve Windows multiply-linked read-only hardlinks in both preview and apply.
  const survivingHardlink = join(root, 'surviving-hardlink.bin')
  await link(join(oldEntry, 'nested', 'payload.bin'), survivingHardlink)
  const winPreview = await reclaimElectronDists({
    repoRoot: mainRepo,
    apply: false,
    platform: 'win32',
    report: () => {},
    warn: () => {}
  })
  expect(winPreview.pruned.removed).toBe(0)
  const winResult = await reclaimElectronDists({
    repoRoot: mainRepo,
    apply: true,
    platform: 'win32',
    report: () => {},
    warn: () => {}
  })
  expect(winResult.pruned.removed).toBe(0)
  expect((await lstat(oldEntry)).isDirectory()).toBe(true)
  await rm(survivingHardlink)

  // Restore a concurrently published replacement (staged separately for a distinct inode) before quarantine rename.
  let replaced = false
  const raceResult = await reclaimElectronDists({
    repoRoot: mainRepo,
    apply: true,
    renameEntry: async (from, to) => {
      if (!replaced && from === oldEntry) {
        replaced = true
        const stagedReplacement = join(cacheRoot, 'staged-replacement')
        await mkdir(stagedReplacement, { recursive: true })
        await writeFile(join(stagedReplacement, 'fresh.txt'), 'fresh publish')
        await rm(oldEntry, { recursive: true, force: true })
        await rename(stagedReplacement, oldEntry)
      }
      await rename(from, to)
    },
    report: () => {},
    warn: () => {}
  })
  expect(raceResult.pruned.removed).toBe(0)
  expect(await readFile(join(oldEntry, 'fresh.txt'), 'utf8')).toBe('fresh publish')

  // Symlinked worktree root still protects its old (40-day) Electron version.
  const aliasOldEntry = await seedCacheEntry(cacheRoot, '43.2.0-darwin-arm64', 40)
  const aliasedSibling = join(root, 'sibling-alias')
  await symlink(sibling, aliasedSibling, process.platform === 'win32' ? 'junction' : 'dir')
  await mkdir(join(sibling, 'node_modules', 'electron'), { recursive: true })
  await writeFile(
    join(sibling, 'node_modules', 'electron', 'package.json'),
    JSON.stringify({ name: 'electron', version: '43.2.0' })
  )
  const aliasResult = await reclaimElectronDists({
    repoRoot: mainRepo,
    repository: { commonDirectory: join(mainRepo, '.git'), worktrees: [mainRepo, aliasedSibling] },
    apply: true,
    report: () => {},
    warn: () => {}
  })
  expect(aliasResult.pruned.removed).toBe(0)
  expect((await lstat(aliasOldEntry)).isDirectory()).toBe(true)

  // Symlinked electron cache parent refuses to follow into external directory.
  const externalCache = join(root, 'external-cache')
  await mkdir(externalCache)
  const externalEntry = await seedCacheEntry(externalCache, '40.0.0-darwin-arm64', 90)
  await rm(cacheRoot, { recursive: true, force: true })
  await symlink(externalCache, cacheRoot, process.platform === 'win32' ? 'junction' : 'dir')
  const linkedParentResult = await reclaimElectronDists({
    repoRoot: mainRepo,
    apply: true,
    report: () => {},
    warn: () => {}
  })
  expect(linkedParentResult.pruned.removed).toBe(0)
  expect((await lstat(externalEntry)).isDirectory()).toBe(true)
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
