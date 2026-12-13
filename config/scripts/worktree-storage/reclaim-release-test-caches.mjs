#!/usr/bin/env node
import { lstat, mkdir, readFile, readdir, realpath, rm, rmdir, utimes } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { localRepositoryWorktrees } from './local-repository-worktrees.mjs'
import { getDevBundleProcessTable } from '../development/electron-bundle-cache/dev-electron-bundle-cache.mjs'
import { worktreeActiveSince } from './worktree-recent-activity.mjs'
import { CHECKOUT_FORMAT } from '../../../tests/e2e/cross-version-wire/release-checkouts/release-checkout-publication.ts'
import {
  crossVersionFixtureCacheKey,
  crossVersionFixtureCacheNamespace
} from '../../../tests/e2e/cross-version-wire/cross-version-fixture-cache.ts'

const COMMIT = '(?:[\\da-f]{40}|[\\da-f]{64})'
const LOCAL_ENTRY = new RegExp(`^(${COMMIT})-format-([1-9]\\d*)$`)
const SHARED_ENTRY = new RegExp(`^(${COMMIT})$`)
const DAY_MS = 24 * 60 * 60 * 1000
const uid = process.platform === 'win32' ? undefined : process.getuid?.()

/** A temp cache directory this user owns alone, as the harness claims them; one another user owns
 *  or can write would let that user choose what cleanup removes. */
function ownedByThisUser(info) {
  return (
    (uid === undefined || info.uid === uid) &&
    (process.platform === 'win32' || (info.mode & 0o022) === 0)
  )
}

async function directory(path) {
  try {
    const info = await lstat(path)
    return info.isDirectory() && !info.isSymbolicLink() ? info : null
  } catch (error) {
    if (error.code === 'ENOENT') {
      return null
    }
    throw error
  }
}

async function removeEmptyDirectory(targetPath) {
  try {
    await rmdir(targetPath)
  } catch (error) {
    if (
      error.code !== 'ENOENT' &&
      error.code !== 'ENOTEMPTY' &&
      error.code !== 'EEXIST' &&
      error.code !== 'EBUSY' &&
      error.code !== 'EPERM'
    ) {
      throw error
    }
  }
}

const LOCK_HEARTBEAT_MS = 10_000

async function hasExistingLockArtifact(targetPath) {
  try {
    await lstat(`${targetPath}.lock`)
    return true
  } catch (error) {
    if (error.code === 'ENOENT') {
      return false
    }
    throw error
  }
}

/** Exclusive lock that never takes over existing/stale locks and releases with empty-only rmdir. */
async function acquireCleanupLock(targetPath) {
  const lockPath = `${targetPath}.lock`
  try {
    await mkdir(lockPath)
  } catch (error) {
    if (error.code === 'EEXIST' || (process.platform === 'win32' && error.code === 'EPERM')) {
      throw Object.assign(new Error('Lock already held'), { code: 'ELOCKED' })
    }
    throw error
  }
  const owned = await lstat(lockPath, { bigint: true })
  let compromised = null
  const verify = async () => {
    if (compromised) {
      throw compromised
    }
    let current
    try {
      current = await lstat(lockPath, { bigint: true })
    } catch (error) {
      compromised = error
      throw error
    }
    if (
      !current.isDirectory() ||
      current.isSymbolicLink() ||
      current.dev !== owned.dev ||
      current.ino !== owned.ino
    ) {
      compromised = new Error(`Lock ownership lost for ${lockPath}`)
      throw compromised
    }
  }
  const timer = setInterval(() => {
    void verify()
      .then(() => {
        const now = new Date()
        return utimes(lockPath, now, now)
      })
      .catch((error) => {
        compromised ??= error
      })
  }, LOCK_HEARTBEAT_MS)
  timer.unref?.()
  const release = async () => {
    clearInterval(timer)
    try {
      const current = await lstat(lockPath, { bigint: true })
      if (
        current.isDirectory() &&
        !current.isSymbolicLink() &&
        current.dev === owned.dev &&
        current.ino === owned.ino
      ) {
        await removeEmptyDirectory(lockPath)
      }
    } catch (error) {
      if (error.code !== 'ENOENT') {
        throw error
      }
    }
  }
  return { verify, release }
}

async function descend(root, parts) {
  let path = root
  for (const part of parts) {
    path = join(path, part)
    if (!(await directory(path))) {
      return null
    }
  }
  return path
}

/** Whether `seen` is still the directory it was read as, this user's alone. Read again right before a
 *  removal under it: another directory put in its place was never the one checked. */
async function sameOwnedDirectory(seen) {
  const current = await directory(seen.path)
  return (
    current !== null &&
    current.dev === seen.dev &&
    current.ino === seen.ino &&
    ownedByThisUser(current)
  )
}

async function matchingStamp(path, commit, format) {
  try {
    const marker = join(path, 'checkout-stamp.json')
    const info = await lstat(marker)
    if (!info.isFile() || info.isSymbolicLink() || info.size > 4096) {
      return false
    }
    const value = JSON.parse(await readFile(marker, 'utf8'))
    return value?.commit === commit && value?.format === format
  } catch (error) {
    if (error.code === 'ENOENT' || error instanceof SyntaxError) {
      return false
    }
    throw error
  }
}

async function logicalBytes(root) {
  let bytes = 0
  const pending = [root]
  while (pending.length) {
    const path = pending.pop()
    for (const entry of await readdir(path, { withFileTypes: true })) {
      const child = join(path, entry.name)
      const info = await lstat(child)
      if (info.isDirectory() && !info.isSymbolicLink()) {
        pending.push(child)
      } else if (info.isFile() && !info.isSymbolicLink()) {
        bytes += info.size
      }
    }
  }
  return bytes
}

export async function reclaimReleaseTestCaches({
  repoRoot = process.cwd(),
  apply = false,
  testsStopped = false,
  minAgeDays = 30,
  idleDays = 7,
  nowMs = Date.now(),
  targets,
  /** Where the harness keeps its per-repository cache; the system temp directory unless a test says else. */
  temporaryBase,
  getProcessTable = getDevBundleProcessTable,
  report = console.log
} = {}) {
  if (!Number.isFinite(minAgeDays) || minAgeDays < 0) {
    throw new Error('--min-age-days requires a non-negative number')
  }
  if (!Number.isFinite(idleDays) || idleDays < 0) {
    throw new Error('--idle-days requires a non-negative number')
  }
  const { commonDirectory, worktrees } = targets ?? (await localRepositoryWorktrees(repoRoot))
  const cutoff = nowMs - minAgeDays * DAY_MS
  const idleCutoff = nowMs - idleDays * DAY_MS
  const processTable = testsStopped ? '' : getProcessTable()
  const result = { entries: 0, logicalBytes: 0, protected: 0 }

  async function processEntry(path, commit, format, recheckParents, verifyLease = async () => {}) {
    const info = await directory(path)
    if (!info || info.mtimeMs > cutoff || !(await matchingStamp(path, commit, format))) {
      return
    }
    if (!apply) {
      if (await hasExistingLockArtifact(path)) {
        result.protected += 1
        report(`skip locked cache ${JSON.stringify(path)}`)
        return
      }
    }
    let entryLock = null
    try {
      if (apply) {
        entryLock = await acquireCleanupLock(path)
      }
    } catch (error) {
      if (error.code !== 'ELOCKED') {
        throw error
      }
      result.protected += 1
      report(`skip locked cache ${JSON.stringify(path)}`)
      return
    }
    try {
      const bytes = await logicalBytes(path)
      if (apply) {
        await verifyLease()
        await entryLock.verify()
        if (!(await recheckParents())) {
          return
        }
        const current = await directory(path)
        if (
          !current ||
          current.dev !== info.dev ||
          current.ino !== info.ino ||
          current.mtimeMs > cutoff ||
          !(await matchingStamp(path, commit, format))
        ) {
          return
        }
        await verifyLease()
        await entryLock.verify()
        await rm(path, { recursive: true, force: true })
      }
      result.entries += 1
      result.logicalBytes += bytes
      report(
        `${apply ? 'removed' : 'would remove'} ${JSON.stringify(path)} ${(bytes / 1024 ** 2).toFixed(1)} MiB logical`
      )
    } finally {
      await entryLock?.release()
    }
  }

  // Older harnesses hold no lease while tests read a checkout, so only idle worktrees are safe.
  const idleOnly = (worktree) => {
    let active
    return async () => {
      if (active === undefined) {
        active = !testsStopped && (await worktreeActiveSince(worktree, idleCutoff, processTable))
        result.protected += active ? 1 : 0
      }
      return active
    }
  }
  /** The stamped checkouts under one cache's release labels; `recheckRoot` re-reads the directories
   *  the cache was found through, so a removal stays under those. */
  const visitCheckouts = async (cache, isActive, recheckRoot = async () => true) => {
    for (const label of await readdir(cache, { withFileTypes: true })) {
      if (!label.isDirectory() || label.isSymbolicLink()) {
        continue
      }
      const labelRoot = join(cache, label.name)
      for (const entry of await readdir(labelRoot, { withFileTypes: true })) {
        const match = LOCAL_ENTRY.exec(entry.name)
        if (!entry.isDirectory() || !match || Number(match[2]) > CHECKOUT_FORMAT) {
          continue
        }
        if (await isActive()) {
          break
        }
        await processEntry(
          join(labelRoot, entry.name),
          match[1],
          Number(match[2]),
          async () => Boolean(await descend(cache, [label.name])) && recheckRoot()
        )
      }
    }
  }

  for (const worktree of new Set(worktrees)) {
    const cache = await descend(worktree, ['tests', 'e2e', '.cross-version-checkouts'])
    if (cache) {
      await visitCheckouts(cache, idleOnly(worktree))
    }
  }

  // The harness now extracts into a per-user cache under the temp directory, one key per repository.
  // The temp directory is shared, so a removal goes only through directories read as this user's
  // alone: the namespace, and the key's own. Each is read again right before a removal under it.
  const namespace = join(
    await realpath(temporaryBase ?? tmpdir()),
    crossVersionFixtureCacheNamespace()
  )
  const cacheRoot = async (path) => {
    const info = await directory(path)
    if (!info) {
      return null
    }
    if (!ownedByThisUser(info)) {
      result.protected += 1
      report(`skip cache another user owns or can write ${JSON.stringify(path)}`)
      return null
    }
    return { path, dev: info.dev, ino: info.ino }
  }
  const namespaceRoot = await cacheRoot(namespace)
  if (namespaceRoot) {
    const worktreeByKey = new Map()
    for (const worktree of new Set(worktrees)) {
      // Git lists a worktree as registered; a harness may have read the same checkout by its real path.
      for (const path of new Set([worktree, await realpath(worktree).catch(() => worktree)])) {
        worktreeByKey.set(crossVersionFixtureCacheKey(path), worktree)
      }
    }
    for (const key of await readdir(namespace, { withFileTypes: true })) {
      if (!key.isDirectory() || key.isSymbolicLink()) {
        continue
      }
      const keyPath = join(namespace, key.name)
      const keyRoot = await cacheRoot(keyPath)
      if (!keyRoot) {
        continue
      }
      const worktree = worktreeByKey.get(key.name)
      if (!worktree && !testsStopped) {
        result.protected += 1
        report(
          `skip cache of a repository no listed worktree is ${JSON.stringify(keyPath)} (rerun with --tests-stopped)`
        )
        continue
      }
      await visitCheckouts(
        keyPath,
        worktree ? idleOnly(worktree) : async () => false,
        async () => (await sameOwnedDirectory(namespaceRoot)) && sameOwnedDirectory(keyRoot)
      )
    }
  }

  const shared = await descend(commonDirectory, ['orca-cache', 'release-source'])
  if (shared) {
    for (const entry of await readdir(shared, { withFileTypes: true })) {
      if (!entry.isDirectory()) {
        continue
      }
      const match = /^format-([1-9]\d*)$/.exec(entry.name)
      if (match) {
        const format = Number(match[1])
        if (format > CHECKOUT_FORMAT || !(await directory(join(shared, entry.name)))) {
          continue
        }
        const visit = async (formatRoot, verifyLease) => {
          for (const seed of await readdir(formatRoot, { withFileTypes: true })) {
            const key = SHARED_ENTRY.exec(seed.name)
            if (!seed.isDirectory() || !key) {
              continue
            }
            await processEntry(
              join(formatRoot, seed.name),
              key[1],
              format,
              async () =>
                Boolean(
                  await descend(commonDirectory, ['orca-cache', 'release-source', entry.name])
                ),
              verifyLease
            )
          }
        }
        const formatRootPath = join(shared, entry.name)
        const maintenanceTarget = join(formatRootPath, 'maintenance')
        if (!apply) {
          if (await hasExistingLockArtifact(maintenanceTarget)) {
            result.protected += 1
            report(`skip locked shared format ${entry.name}`)
            continue
          }
          await visit(formatRootPath, async () => {})
        } else {
          let formatLock = null
          try {
            formatLock = await acquireCleanupLock(maintenanceTarget)
          } catch (error) {
            if (error.code !== 'ELOCKED') {
              throw error
            }
            result.protected += 1
            report(`skip locked shared format ${entry.name}`)
            continue
          }
          try {
            await visit(formatRootPath, formatLock.verify)
          } finally {
            await formatLock.release()
          }
          if (testsStopped && format < CHECKOUT_FORMAT) {
            await removeEmptyDirectory(formatRootPath)
          }
        }
        continue
      }

      const legacyCommit = SHARED_ENTRY.exec(entry.name)
      if (!legacyCommit) {
        continue
      }
      const legacyRoot = join(shared, entry.name)
      if (!(await directory(legacyRoot))) {
        continue
      }
      if (!testsStopped) {
        result.protected += 1
        report(
          `skip legacy shared cache ${JSON.stringify(legacyRoot)} (rerun with --tests-stopped)`
        )
        continue
      }
      for (const child of await readdir(legacyRoot, { withFileTypes: true })) {
        const childMatch = LOCAL_ENTRY.exec(child.name)
        if (
          !child.isDirectory() ||
          !childMatch ||
          childMatch[1] !== legacyCommit[1] ||
          Number(childMatch[2]) >= CHECKOUT_FORMAT
        ) {
          continue
        }
        await processEntry(
          join(legacyRoot, child.name),
          childMatch[1],
          Number(childMatch[2]),
          async () =>
            Boolean(await descend(commonDirectory, ['orca-cache', 'release-source', entry.name]))
        )
      }
      if (apply) {
        await removeEmptyDirectory(legacyRoot)
      }
    }
  }
  report(
    `${apply ? 'Removed' : 'Would remove'} ${result.entries} cache(s); ${(result.logicalBytes / 1024 ** 3).toFixed(2)} GiB logical file data; retained caches in ${result.protected} active worktree(s) or locked location(s). Shared blocks affect actual savings.`
  )
  return result
}

if (process.argv[1] && resolve(process.argv[1]) === resolve(import.meta.filename)) {
  const options = {}
  for (let index = 2; index < process.argv.length; index += 1) {
    const argument = process.argv[index]
    if (argument === '--help') {
      console.log(
        'Usage: node config/scripts/worktree-storage/reclaim-release-test-caches.mjs [--repo DIRECTORY] [--min-age-days 30] [--idle-days 7] [--tests-stopped] [--apply]'
      )
      process.exit(0)
    }
    if (argument === '--apply') {
      options.apply = true
    } else if (argument === '--tests-stopped') {
      options.testsStopped = true
    } else if (
      argument === '--repo' ||
      argument === '--min-age-days' ||
      argument === '--idle-days'
    ) {
      const value = process.argv[++index]
      if (!value || value.startsWith('--')) {
        throw new Error(`${argument} requires a value`)
      }
      if (argument === '--repo') {
        options.repoRoot = resolve(value)
      } else if (argument === '--idle-days') {
        options.idleDays = Number(value)
      } else {
        options.minAgeDays = Number(value)
      }
    } else {
      throw new Error(`Unknown argument: ${argument}`)
    }
  }
  await reclaimReleaseTestCaches(options).catch((error) => {
    console.error(error.message)
    process.exitCode = 1
  })
}
