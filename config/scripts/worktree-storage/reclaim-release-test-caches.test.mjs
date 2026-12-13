import { execFile } from 'node:child_process'
import { renameSync, symlinkSync } from 'node:fs'
import {
  chmod,
  lstat,
  mkdir,
  mkdtemp,
  readFile,
  realpath,
  rm,
  utimes,
  writeFile
} from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { afterEach, expect, it } from 'vitest'
import { CHECKOUT_FORMAT } from '../../../tests/e2e/cross-version-wire/release-checkouts/release-checkout-publication.ts'
import {
  crossVersionFixtureCacheKey,
  crossVersionFixtureCacheNamespace
} from '../../../tests/e2e/cross-version-wire/cross-version-fixture-cache.ts'
import { reclaimReleaseTestCaches } from './reclaim-release-test-caches.mjs'

const run = promisify(execFile)

const roots = []
afterEach(async () => {
  for (const root of roots.splice(0)) {
    await rm(root, { recursive: true, force: true })
  }
})

const OLD_COMMIT = '75ea50273328d9bd5465170d10a098711d61b5a4'
const RECENT_COMMIT = '9dd8812384db85d0b4ede2d1e37f9d73bdb4ea8c'
const LOCKED_COMMIT = '4444444444444444444444444444444444444444'
/** A cache key of the temp cache's shape that no worktree below hashes to. */
const UNLISTED_KEY = '0123456789abcdef'

async function seedStampedCheckout(dir, commit, format, ageDays) {
  await mkdir(dir, { recursive: true })
  await writeFile(join(dir, 'checkout-stamp.json'), JSON.stringify({ commit, format }, null, 2))
  await writeFile(join(dir, 'payload.txt'), 'release-checkout-bytes')
  const mtime = new Date(Date.now() - ageDays * 24 * 60 * 60 * 1000)
  await utimes(dir, mtime, mtime)
}

it('reclaims legacy pre-format release-source entries and removes empty superseded format directories when tests are stopped', async () => {
  const root = await mkdtemp(join(tmpdir(), 'orca-release-reclaim-'))
  roots.push(root)
  const commonDirectory = join(root, 'common')
  const shared = join(commonDirectory, 'orca-cache', 'release-source')

  const legacyFormat = Math.max(1, CHECKOUT_FORMAT - 2)
  const legacyDir = join(shared, OLD_COMMIT, `${OLD_COMMIT}-format-${legacyFormat}`)
  await seedStampedCheckout(legacyDir, OLD_COMMIT, legacyFormat, 45)

  const recentLegacyDir = join(shared, RECENT_COMMIT, `${RECENT_COMMIT}-format-${legacyFormat}`)
  await seedStampedCheckout(recentLegacyDir, RECENT_COMMIT, legacyFormat, 5)

  const supersededFormatDir = join(shared, `format-${CHECKOUT_FORMAT - 1}`)
  const supersededSeedDir = join(supersededFormatDir, OLD_COMMIT)
  await seedStampedCheckout(supersededSeedDir, OLD_COMMIT, CHECKOUT_FORMAT - 1, 45)

  const emptySupersededDir = join(shared, `format-${Math.max(1, CHECKOUT_FORMAT - 3)}`)
  await mkdir(emptySupersededDir, { recursive: true })

  const currentFormatDir = join(shared, `format-${CHECKOUT_FORMAT}`)
  await mkdir(currentFormatDir, { recursive: true })

  const targets = { commonDirectory, worktrees: [] }

  // Without --tests-stopped, legacy shared entries and empty format parents stay protected.
  const withoutStopped = await reclaimReleaseTestCaches({
    targets,
    apply: true,
    testsStopped: false,
    report: () => {}
  })
  expect(withoutStopped.entries).toBe(1)
  expect((await lstat(legacyDir)).isDirectory()).toBe(true)
  expect((await lstat(supersededFormatDir)).isDirectory()).toBe(true)
  expect((await lstat(emptySupersededDir)).isDirectory()).toBe(true)

  // Re-seed superseded format seed and verify --tests-stopped preview & apply.
  await seedStampedCheckout(supersededSeedDir, OLD_COMMIT, CHECKOUT_FORMAT - 1, 45)
  const preview = await reclaimReleaseTestCaches({
    targets,
    apply: false,
    testsStopped: true,
    report: () => {}
  })
  expect(preview.entries).toBe(2)
  expect(await readFile(join(legacyDir, 'payload.txt'), 'utf8')).toBe('release-checkout-bytes')

  const applied = await reclaimReleaseTestCaches({
    targets,
    apply: true,
    testsStopped: true,
    report: () => {}
  })
  expect(applied.entries).toBe(2)
  await expect(lstat(join(shared, OLD_COMMIT))).rejects.toMatchObject({ code: 'ENOENT' })
  await expect(lstat(supersededFormatDir)).rejects.toMatchObject({ code: 'ENOENT' })
  await expect(lstat(emptySupersededDir)).rejects.toMatchObject({ code: 'ENOENT' })
  expect((await lstat(recentLegacyDir)).isDirectory()).toBe(true)
  expect((await lstat(currentFormatDir)).isDirectory()).toBe(true)
})

it('preserves legacy entries with missing, wrong-commit, or wrong-format stamps and unexpected non-empty lock siblings', async () => {
  const root = await mkdtemp(join(tmpdir(), 'orca-release-reclaim-invalid-'))
  roots.push(root)
  const commonDirectory = join(root, 'common')
  const shared = join(commonDirectory, 'orca-cache', 'release-source')
  const legacyFormat = Math.max(1, CHECKOUT_FORMAT - 2)
  const oldMtime = new Date(Date.now() - 60 * 24 * 60 * 60 * 1000)

  const missingStampDir = join(shared, OLD_COMMIT, `${OLD_COMMIT}-format-${legacyFormat}`)
  await mkdir(missingStampDir, { recursive: true })
  await writeFile(join(missingStampDir, 'user.txt'), 'keep missing')
  await utimes(missingStampDir, oldMtime, oldMtime)

  const wrongCommitCommit = '1111111111111111111111111111111111111111'
  const wrongCommitDir = join(
    shared,
    wrongCommitCommit,
    `${wrongCommitCommit}-format-${legacyFormat}`
  )
  await seedStampedCheckout(wrongCommitDir, OLD_COMMIT, legacyFormat, 60)

  const wrongFormatCommit = '2222222222222222222222222222222222222222'
  const wrongFormatDir = join(
    shared,
    wrongFormatCommit,
    `${wrongFormatCommit}-format-${legacyFormat}`
  )
  await seedStampedCheckout(wrongFormatDir, wrongFormatCommit, legacyFormat + 1, 60)

  const lockedCommit = '3333333333333333333333333333333333333333'
  const lockedDir = join(shared, lockedCommit, `${lockedCommit}-format-${legacyFormat}`)
  await seedStampedCheckout(lockedDir, lockedCommit, legacyFormat, 60)
  const unexpectedLockDir = `${lockedDir}.lock`
  await mkdir(unexpectedLockDir, { recursive: true })
  await writeFile(join(unexpectedLockDir, 'keep.txt'), 'unrelated lock dir content')
  await utimes(unexpectedLockDir, oldMtime, oldMtime)

  // Live maintenance.lock skips format in both preview and apply; stale non-empty maintenance.lock preserves contents.
  const activeFormatDir = join(shared, `format-${CHECKOUT_FORMAT - 1}`)
  await seedStampedCheckout(join(activeFormatDir, OLD_COMMIT), OLD_COMMIT, CHECKOUT_FORMAT - 1, 60)
  await mkdir(join(activeFormatDir, 'maintenance.lock'), { recursive: true })

  const dirtyLockFormatDir = join(shared, `format-${Math.max(1, CHECKOUT_FORMAT - 3)}`)
  await seedStampedCheckout(
    join(dirtyLockFormatDir, OLD_COMMIT),
    OLD_COMMIT,
    Math.max(1, CHECKOUT_FORMAT - 3),
    60
  )
  const dirtyMaintenanceLock = join(dirtyLockFormatDir, 'maintenance.lock')
  await mkdir(dirtyMaintenanceLock, { recursive: true })
  await writeFile(join(dirtyMaintenanceLock, 'preserve.txt'), 'do not erase')
  await utimes(dirtyMaintenanceLock, oldMtime, oldMtime)

  const preview = await reclaimReleaseTestCaches({
    targets: { commonDirectory, worktrees: [] },
    apply: false,
    testsStopped: true,
    report: () => {}
  })
  expect(preview.entries).toBe(0)
  expect(preview.protected).toBe(3)

  const applied = await reclaimReleaseTestCaches({
    targets: { commonDirectory, worktrees: [] },
    apply: true,
    testsStopped: true,
    report: () => {}
  })
  expect(applied.entries).toBe(0)
  expect(applied.protected).toBe(3)
  expect(await readFile(join(missingStampDir, 'user.txt'), 'utf8')).toBe('keep missing')
  expect(await readFile(join(wrongCommitDir, 'payload.txt'), 'utf8')).toBe('release-checkout-bytes')
  expect(await readFile(join(wrongFormatDir, 'payload.txt'), 'utf8')).toBe('release-checkout-bytes')
  expect(await readFile(join(unexpectedLockDir, 'keep.txt'), 'utf8')).toBe(
    'unrelated lock dir content'
  )
  expect(await readFile(join(dirtyMaintenanceLock, 'preserve.txt'), 'utf8')).toBe('do not erase')
})

/** A Git worktree whose last commit is `ageDays` old, which is all the activity rule reads of an empty one. */
async function worktreeLastMovedDaysAgo(path, ageDays) {
  await mkdir(path, { recursive: true })
  const date = new Date(Date.now() - ageDays * 24 * 60 * 60 * 1000).toISOString()
  await run('git', ['init', '-q'], { cwd: path })
  await run(
    'git',
    [
      '-c',
      'user.name=t',
      '-c',
      'user.email=t@example.com',
      'commit',
      '--allow-empty',
      '-qm',
      'init'
    ],
    { cwd: path, env: { ...process.env, GIT_AUTHOR_DATE: date, GIT_COMMITTER_DATE: date } }
  )
}

it('reclaims checkouts kept in the temp cache as it does checkouts inside a worktree', async () => {
  const root = await mkdtemp(join(tmpdir(), 'orca-release-reclaim-temp-'))
  roots.push(root)
  const temporaryBase = join(root, 'temp')
  await mkdir(temporaryBase, { recursive: true })
  const namespace = join(temporaryBase, crossVersionFixtureCacheNamespace())
  const idle = join(root, 'idle')
  await worktreeLastMovedDaysAgo(idle, 60)
  const active = join(root, 'active')
  await worktreeLastMovedDaysAgo(active, 0)
  const label = 'v1.4.250'
  const cacheOf = (key) => join(namespace, key, label)
  const stamped = async (key, commit, ageDays) => {
    const dir = join(cacheOf(key), `${commit}-format-${CHECKOUT_FORMAT}`)
    await seedStampedCheckout(dir, commit, CHECKOUT_FORMAT, ageDays)
    return dir
  }

  const idleKey = crossVersionFixtureCacheKey(idle)
  const idleOld = await stamped(idleKey, OLD_COMMIT, 45)
  const idleRecent = await stamped(idleKey, RECENT_COMMIT, 2)
  const idleLocked = await stamped(idleKey, LOCKED_COMMIT, 45)
  await mkdir(`${idleLocked}.lock`, { recursive: true })
  const activeOld = await stamped(crossVersionFixtureCacheKey(active), OLD_COMMIT, 45)
  const unlistedOld = await stamped(UNLISTED_KEY, OLD_COMMIT, 45)

  const reports = []
  const reclaim = (testsStopped) =>
    reclaimReleaseTestCaches({
      targets: { commonDirectory: join(root, 'common'), worktrees: [idle, active] },
      temporaryBase,
      apply: true,
      testsStopped,
      getProcessTable: () => '',
      report: (line) => reports.push(line)
    })

  // An idle worktree's old checkouts go; a publication lock, an active worktree and a repository no
  // listed worktree is keep theirs until tests are known to be stopped.
  const first = await reclaim(false)
  expect(first, reports.join('\n')).toMatchObject({ entries: 1, protected: 3 })
  await expect(lstat(idleOld)).rejects.toMatchObject({ code: 'ENOENT' })
  expect((await lstat(idleRecent)).isDirectory()).toBe(true)
  expect((await lstat(idleLocked)).isDirectory()).toBe(true)
  expect((await lstat(activeOld)).isDirectory()).toBe(true)
  expect((await lstat(unlistedOld)).isDirectory()).toBe(true)

  reports.length = 0
  const second = await reclaim(true)
  expect(second, reports.join('\n')).toMatchObject({ entries: 2, protected: 1 })
  await expect(lstat(activeOld)).rejects.toMatchObject({ code: 'ENOENT' })
  await expect(lstat(unlistedOld)).rejects.toMatchObject({ code: 'ENOENT' })
  expect(await readFile(join(idleLocked, 'payload.txt'), 'utf8')).toBe('release-checkout-bytes')
})

/** A temp cache under `temporaryBase` for a repository no worktree is, holding one old stamped
 *  checkout per commit given under one release label. */
async function seedTempCache(root, key, commits) {
  const temporaryBase = join(root, 'temp')
  const namespace = join(temporaryBase, crossVersionFixtureCacheNamespace())
  const keyRoot = join(namespace, key)
  const labelRoot = join(keyRoot, 'v1.4.250')
  const checkouts = commits.map((commit) => `${join(labelRoot, commit)}-format-${CHECKOUT_FORMAT}`)
  for (const [index, commit] of commits.entries()) {
    await seedStampedCheckout(checkouts[index], commit, CHECKOUT_FORMAT, 45)
  }
  return {
    temporaryBase,
    namespace,
    keyRoot,
    checkouts,
    reclaim: (report) =>
      reclaimReleaseTestCaches({
        targets: { commonDirectory: join(root, 'common'), worktrees: [] },
        temporaryBase,
        apply: true,
        testsStopped: true,
        report
      })
  }
}

/** How many of these checkouts still hold their payload. */
async function payloadsLeft(checkouts) {
  const left = await Promise.all(
    checkouts.map((dir) =>
      readFile(join(dir, 'payload.txt'), 'utf8').then(
        () => 1,
        () => 0
      )
    )
  )
  return left.reduce((total, count) => total + count, 0)
}

/** A removal from the temp cache goes through the namespace every key sits in and through the key's
 *  own directory; neither may be another's, or become another, after it was read. */
const THROUGH = [
  { through: 'namespace', pathOf: (cache) => cache.namespace },
  { through: 'cache', pathOf: (cache) => cache.keyRoot }
]

for (const { through, pathOf } of THROUGH) {
  it.skipIf(process.platform === 'win32')(
    `leaves a temp cache under a ${through} another user owns or can write`,
    async () => {
      const root = await mkdtemp(join(tmpdir(), 'orca-release-reclaim-foreign-'))
      roots.push(root)
      const cache = await seedTempCache(root, UNLISTED_KEY, [OLD_COMMIT])
      await chmod(pathOf(cache), 0o777)
      const lines = []

      const result = await cache.reclaim((line) => lines.push(line))

      expect(result.entries).toBe(0)
      expect(result.protected).toBe(1)
      expect(lines).toContain(
        `skip cache another user owns or can write ${JSON.stringify(await realpath(pathOf(cache)))}`
      )
      expect(await payloadsLeft(cache.checkouts)).toBe(1)
    }
  )
}

it.skipIf(process.platform === 'win32')(
  'removes no further checkout once the namespace was replaced by a link after it was read',
  async () => {
    const root = await mkdtemp(join(tmpdir(), 'orca-release-reclaim-relinked-'))
    roots.push(root)
    const cache = await seedTempCache(root, UNLISTED_KEY, [OLD_COMMIT, RECENT_COMMIT])
    const moved = `${cache.namespace}-moved`
    let replaced = false

    const result = await cache.reclaim((line) => {
      // One checkout is gone; a link to where the namespace moved takes its place.
      if (!replaced && line.startsWith('removed')) {
        replaced = true
        renameSync(cache.namespace, moved)
        symlinkSync(moved, cache.namespace, 'dir')
      }
    })

    expect(result.entries).toBe(1)
    expect(
      await payloadsLeft(cache.checkouts.map((path) => path.replace(cache.namespace, moved)))
    ).toBe(1)
  }
)

it.skipIf(process.platform === 'win32')(
  'removes no further checkout once the cache was replaced by another directory after it was read',
  async () => {
    const root = await mkdtemp(join(tmpdir(), 'orca-release-reclaim-replaced-'))
    roots.push(root)
    const commits = [OLD_COMMIT, RECENT_COMMIT]
    const cache = await seedTempCache(root, UNLISTED_KEY, commits)
    const other = await seedTempCache(root, '0fedcba987654321', commits)
    const moved = `${cache.keyRoot}-moved`
    let replaced = false

    const result = await cache.reclaim((line) => {
      // One checkout is gone; a directory holding the same ones takes the cache's place.
      if (!replaced && line.startsWith('removed')) {
        replaced = true
        renameSync(cache.keyRoot, moved)
        renameSync(other.keyRoot, cache.keyRoot)
      }
    })

    expect(result.entries).toBe(1)
    // The other checkout went nowhere with the cache that was read, and the directory that took its
    // place kept both of its own.
    expect(
      (await payloadsLeft(cache.checkouts.map((path) => path.replace(cache.keyRoot, moved)))) +
        (await payloadsLeft(cache.checkouts))
    ).toBe(3)
  }
)
