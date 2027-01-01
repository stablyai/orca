#!/usr/bin/env node
import { lstat, mkdir, readFile, readdir, rm, rmdir, utimes } from 'node:fs/promises'
import { basename, join, resolve } from 'node:path'
import { localRepositoryWorktrees } from './local-repository-worktrees.mjs'
import { getDevBundleProcessTable } from '../development/electron-bundle-cache/dev-electron-bundle-cache.mjs'
import { worktreeActiveSince } from './worktree-recent-activity.mjs'
import { CHECKOUT_FORMAT } from '../../../tests/e2e/cross-version-wire/release-checkouts/release-checkout-publication.ts'

const COMMIT = '(?:[\\da-f]{40}|[\\da-f]{64})'
const LOCAL_ENTRY = new RegExp(`^(${COMMIT})-format-([1-9]\\d*)$`)
const SHARED_ENTRY = new RegExp(`^(${COMMIT})$`)
const DAY_MS = 24 * 60 * 60 * 1000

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

const LOCAL_CACHE = ['tests', 'e2e', '.cross-version-checkouts']
const SHARED_CACHE = ['orca-cache', 'release-source']
const NO_LOCK = { verify: async () => {}, release: async () => {} }

/** The lock for deleting under `targetPath`; a preview only looks. Null, and reported, if another holds it. */
async function lockForCleanup({ apply, result, report }, targetPath, label) {
  if (apply) {
    try {
      return await acquireCleanupLock(targetPath)
    } catch (error) {
      if (error.code !== 'ELOCKED') {
        throw error
      }
    }
  } else if (!(await hasExistingLockArtifact(targetPath))) {
    return NO_LOCK
  }
  result.protected += 1
  report(`skip locked ${label}`)
  return null
}

/** Removes one checkout if it is old and its stamp matches. `isReachable` and `parentLock` guard against
 *  its parents changing while it is measured. */
async function reclaimCheckout(run, { path, commit, format, isReachable, parentLock = NO_LOCK }) {
  const { apply, cutoff, result, report } = run
  const isReclaimable = async (info) =>
    Boolean(info) && info.mtimeMs <= cutoff && (await matchingStamp(path, commit, format))
  const info = await directory(path)
  if (!(await isReclaimable(info))) {
    return
  }
  const lock = await lockForCleanup(run, path, `cache ${JSON.stringify(path)}`)
  if (!lock) {
    return
  }
  try {
    const bytes = await logicalBytes(path)
    if (apply) {
      await parentLock.verify()
      await lock.verify()
      if (!(await isReachable())) {
        return
      }
      const current = await directory(path)
      const isSame = current?.dev === info.dev && current?.ino === info.ino
      if (!isSame || !(await isReclaimable(current))) {
        return
      }
      await parentLock.verify()
      await lock.verify()
      await rm(path, { recursive: true, force: true })
    }
    result.entries += 1
    result.logicalBytes += bytes
    report(
      `${apply ? 'removed' : 'would remove'} ${JSON.stringify(path)} ${(bytes / 1024 ** 2).toFixed(1)} MiB logical`
    )
  } finally {
    await lock.release()
  }
}

/** Checkouts inside one worktree. */
async function reclaimWorktreeCheckouts(run, worktree) {
  const cache = await descend(worktree, LOCAL_CACHE)
  if (!cache) {
    return
  }
  // Older harnesses hold no lease while tests read a checkout, so only idle worktrees are safe.
  let active
  const isActive = async () => {
    if (active === undefined) {
      active =
        !run.testsStopped && (await worktreeActiveSince(worktree, run.idleCutoff, run.processTable))
      run.result.protected += active ? 1 : 0
    }
    return active
  }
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
      await reclaimCheckout(run, {
        path: join(labelRoot, entry.name),
        commit: match[1],
        format: Number(match[2]),
        isReachable: async () => Boolean(await descend(worktree, [...LOCAL_CACHE, label.name]))
      })
    }
  }
}

/** `format-<n>` of the shared cache, which every worktree of the repository uses. */
async function reclaimSharedFormat(run, formatRoot, format, isReachable) {
  const lock = await lockForCleanup(
    run,
    join(formatRoot, 'maintenance'),
    `shared format ${basename(formatRoot)}`
  )
  if (!lock) {
    return
  }
  try {
    for (const seed of await readdir(formatRoot, { withFileTypes: true })) {
      const key = SHARED_ENTRY.exec(seed.name)
      if (!seed.isDirectory() || !key) {
        continue
      }
      await reclaimCheckout(run, {
        path: join(formatRoot, seed.name),
        commit: key[1],
        format,
        isReachable,
        parentLock: lock
      })
    }
  } finally {
    await lock.release()
  }
  if (run.apply && run.testsStopped && format < CHECKOUT_FORMAT) {
    await removeEmptyDirectory(formatRoot)
  }
}

/** `<commit>/<commit>-format-<n>` of the shared cache, which no lock protects. */
async function reclaimLegacyShared(run, legacyRoot, commit, isReachable) {
  if (!run.testsStopped) {
    run.result.protected += 1
    run.report(
      `skip legacy shared cache ${JSON.stringify(legacyRoot)} (rerun with --tests-stopped)`
    )
    return
  }
  for (const child of await readdir(legacyRoot, { withFileTypes: true })) {
    const match = LOCAL_ENTRY.exec(child.name)
    if (
      !child.isDirectory() ||
      !match ||
      match[1] !== commit ||
      Number(match[2]) >= CHECKOUT_FORMAT
    ) {
      continue
    }
    await reclaimCheckout(run, {
      path: join(legacyRoot, child.name),
      commit,
      format: Number(match[2]),
      isReachable
    })
  }
  if (run.apply) {
    await removeEmptyDirectory(legacyRoot)
  }
}

async function reclaimSharedCheckouts(run, commonDirectory) {
  const shared = await descend(commonDirectory, SHARED_CACHE)
  if (!shared) {
    return
  }
  for (const entry of await readdir(shared, { withFileTypes: true })) {
    const format = Number(/^format-([1-9]\d*)$/.exec(entry.name)?.[1] ?? 0)
    const legacyCommit = SHARED_ENTRY.exec(entry.name)?.[1]
    const root = join(shared, entry.name)
    if (
      !entry.isDirectory() ||
      (!format && !legacyCommit) ||
      format > CHECKOUT_FORMAT ||
      !(await directory(root))
    ) {
      continue
    }
    const isReachable = async () =>
      Boolean(await descend(commonDirectory, [...SHARED_CACHE, entry.name]))
    await (format
      ? reclaimSharedFormat(run, root, format, isReachable)
      : reclaimLegacyShared(run, root, legacyCommit, isReachable))
  }
}

export async function reclaimReleaseTestCaches({
  repoRoot = process.cwd(),
  apply = false,
  testsStopped = false,
  minAgeDays = 30,
  idleDays = 7,
  nowMs = Date.now(),
  targets,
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
  const result = { entries: 0, logicalBytes: 0, protected: 0 }
  const run = {
    apply,
    testsStopped,
    cutoff: nowMs - minAgeDays * DAY_MS,
    idleCutoff: nowMs - idleDays * DAY_MS,
    processTable: testsStopped ? '' : getProcessTable(),
    result,
    report
  }
  for (const worktree of new Set(worktrees)) {
    await reclaimWorktreeCheckouts(run, worktree)
  }
  await reclaimSharedCheckouts(run, commonDirectory)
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
