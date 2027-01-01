import { randomUUID } from 'node:crypto'
import { readdirSync, statSync } from 'node:fs'
import { chmod, lstat, readdir, readFile, rename, rm, stat } from 'node:fs/promises'
import path from 'node:path'
import { isProcessAlive } from '../development/remote-session-cleanup/remote-agent-session-process-cleanup.mjs'

export const DAY_MS = 24 * 60 * 60 * 1000
export const DEFAULT_CACHE_MIN_AGE_DAYS = 7
export const DEFAULT_STAGING_GRACE_MS = 60 * 60 * 1000
const CACHE_ROOT_SEGMENTS = ['orca-cache', 'electron']
const ELECTRON_VERSION = '\\d+\\.\\d+\\.\\d+(?:-[0-9A-Za-z.-]+)?'
const ELECTRON_PLATFORM = 'darwin|mas|linux|win32|freebsd|openbsd'
const ELECTRON_ARCH = 'arm64|x64|ia32|arm|armv7l|mips64el|ppc64|s390x|riscv64'
const CACHE_ENTRY_PATTERN = new RegExp(
  `^(${ELECTRON_VERSION})-(${ELECTRON_PLATFORM})-(${ELECTRON_ARCH})$`
)
const STAGING_ENTRY_PATTERN = new RegExp(
  `^(${ELECTRON_VERSION})-(${ELECTRON_PLATFORM})-(${ELECTRON_ARCH})\\.(staging|unusable|pruning)-([1-9]\\d*)-[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$`,
  'i'
)

/** Apparent size, walked in Node: `du` does not exist on Windows, where it silently reported 0. */
export function measureTreeBytes(targetPath) {
  let total = 0
  let entries
  try {
    entries = readdirSync(targetPath, { withFileTypes: true })
  } catch {
    return 0
  }
  for (const entry of entries) {
    const entryPath = path.join(targetPath, entry.name)
    if (entry.isDirectory()) {
      total += measureTreeBytes(entryPath)
    } else if (!entry.isSymbolicLink()) {
      total += statSync(entryPath, { throwIfNoEntry: false })?.size ?? 0
    }
  }
  return total
}

async function descendDirectory(root, segments) {
  let current = root
  for (const segment of segments) {
    current = path.join(current, segment)
    try {
      const info = await lstat(current)
      if (!info.isDirectory() || info.isSymbolicLink()) {
        return null
      }
    } catch (error) {
      if (error?.code === 'ENOENT') {
        return null
      }
      throw error
    }
  }
  return current
}

async function readOptionalUtf8(filePath) {
  try {
    return { status: 'ok', content: await readFile(filePath, 'utf8') }
  } catch (error) {
    if (error?.code === 'ENOENT' || error?.code === 'ENOTDIR') {
      return { status: 'missing' }
    }
    return { status: 'error', error }
  }
}

/** Collect Electron cache entries referenced by any live worktree, including excluded ones. */
async function collectReferencedElectronEntries(worktrees) {
  const versions = new Set()
  const entryNames = new Set()
  for (const worktree of worktrees) {
    try {
      const info = await stat(worktree)
      if (!info.isDirectory()) {
        continue
      }
    } catch (error) {
      if (error?.code === 'ENOENT') {
        continue
      }
      return { complete: false, versions, entryNames }
    }

    const electronPackageDir = path.join(worktree, 'node_modules', 'electron')
    const pkg = await readOptionalUtf8(path.join(electronPackageDir, 'package.json'))
    if (pkg.status === 'error') {
      return { complete: false, versions, entryNames }
    }
    if (pkg.status === 'ok') {
      try {
        const version = JSON.parse(pkg.content)?.version
        if (typeof version === 'string' && version.trim()) {
          versions.add(version.trim())
        } else {
          return { complete: false, versions, entryNames }
        }
      } catch {
        return { complete: false, versions, entryNames }
      }
    }

    const marker = await readOptionalUtf8(path.join(electronPackageDir, '.orca-shared-dist'))
    if (marker.status === 'error') {
      return { complete: false, versions, entryNames }
    }
    if (marker.status === 'ok' && marker.content.trim()) {
      entryNames.add(marker.content.trim())
    }

    const distVersion = await readOptionalUtf8(path.join(electronPackageDir, 'dist', 'version'))
    if (distVersion.status === 'error') {
      return { complete: false, versions, entryNames }
    }
    if (distVersion.status === 'ok') {
      const trimmed = distVersion.content.trim().replace(/^v/, '')
      if (trimmed) {
        versions.add(trimmed)
      }
    }
  }
  return { complete: true, versions, entryNames }
}

async function hasMultipleHardlinks(targetPath) {
  const stack = [targetPath]
  while (stack.length > 0) {
    const dir = stack.pop()
    const entries = await readdir(dir, { withFileTypes: true })
    for (const entry of entries) {
      const entryPath = path.join(dir, entry.name)
      const info = await lstat(entryPath)
      if (info.isSymbolicLink()) {
        continue
      }
      if (info.isDirectory()) {
        stack.push(entryPath)
      } else if (info.nlink > 1) {
        return true
      }
    }
  }
  return false
}

async function checkMultipleHardlinksSafe(entryPath, warn) {
  try {
    return { status: 'ok', multiple: await hasMultipleHardlinks(entryPath) }
  } catch (error) {
    warn(`skip prune  ${entryPath}  (${error instanceof Error ? error.message : String(error)})`)
    return { status: 'error', multiple: true }
  }
}

async function makeUnsharedTreeWritable(targetPath) {
  const stack = [targetPath]
  const dirs = []
  while (stack.length > 0) {
    const dir = stack.pop()
    dirs.push(dir)
    await chmod(dir, 0o755).catch(() => {})
    const entries = await readdir(dir, { withFileTypes: true }).catch(() => [])
    for (const entry of entries) {
      const entryPath = path.join(dir, entry.name)
      const info = await lstat(entryPath).catch(() => null)
      if (!info || info.isSymbolicLink()) {
        continue
      }
      if (info.isDirectory()) {
        stack.push(entryPath)
      } else if (info.nlink <= 1) {
        // Never clear read-only bits on an inode still hardlinked elsewhere.
        await chmod(entryPath, info.mode | 0o200).catch(() => {})
      }
    }
  }
  for (const dir of dirs.toReversed()) {
    await chmod(dir, 0o755).catch(() => {})
  }
}

async function removeCacheTree(targetPath, platform) {
  if (platform === 'win32' && (await hasMultipleHardlinks(targetPath))) {
    // Node's Windows rm fallback calls chmod(0666) on read-only files, which would mutate shared hardlinks.
    return false
  }
  try {
    await rm(targetPath, { recursive: true, force: true })
    return true
  } catch (error) {
    if (error?.code !== 'EACCES' && error?.code !== 'EPERM') {
      throw error
    }
    if (platform === 'win32' && (await hasMultipleHardlinks(targetPath))) {
      return false
    }
    await makeUnsharedTreeWritable(targetPath)
    await rm(targetPath, { recursive: true, force: true })
    return true
  }
}

function sameDirectoryIdentity(left, right) {
  return (
    left.isDirectory() &&
    !left.isSymbolicLink() &&
    left.dev === right.dev &&
    left.ino === right.ino &&
    left.mtimeNs === right.mtimeNs
  )
}

const RETAINED = { outcome: 'retained', bytes: 0 }
const SKIPPED = { outcome: 'skipped', bytes: 0 }

/** Checks, measures and removes one entry; `remove` resolves to false when the entry has to stay. */
async function pruneEntry({ apply, platform, report, warn }, entryPath, label, remove) {
  if (platform === 'win32') {
    const hardlinks = await checkMultipleHardlinksSafe(entryPath, warn)
    if (hardlinks.status === 'error') {
      return SKIPPED
    }
    if (hardlinks.multiple) {
      return RETAINED
    }
  }
  const size = measureTreeBytes(entryPath)
  const description = `${entryPath}  ${(size / 1024 ** 3).toFixed(2)} GiB  (${label})`
  if (!apply) {
    report(`would prune  ${description}`)
    return { outcome: 'removed', bytes: size }
  }
  try {
    if (!(await remove())) {
      return RETAINED
    }
    report(`pruned  ${description}`)
    return { outcome: 'removed', bytes: size }
  } catch (error) {
    warn(`skip prune  ${entryPath}  (${error instanceof Error ? error.message : String(error)})`)
    return SKIPPED
  }
}

async function cacheRootIsUnchanged({ commonDirectory, cacheRoot }) {
  return (await descendDirectory(commonDirectory, CACHE_ROOT_SEGMENTS)) === cacheRoot
}

async function isSameOldDirectory(entryPath, info, cutoffMs) {
  const current = await lstat(entryPath, { bigint: true })
  return sameDirectoryIdentity(current, info) && !(Number(current.mtimeMs) > cutoffMs)
}

/** A half-built or half-removed copy whose process is gone. */
async function pruneStagingEntry(sweep, entryPath, info, [, , , , kind, pid]) {
  const { isAlive, platform, stagingCutoffMs } = sweep
  if (isAlive(Number(pid)) || Number(info.mtimeMs) > stagingCutoffMs) {
    return RETAINED
  }
  return pruneEntry(
    sweep,
    entryPath,
    `abandoned ${kind}`,
    async () =>
      (await cacheRootIsUnchanged(sweep)) &&
      (await isSameOldDirectory(entryPath, info, stagingCutoffMs)) &&
      (await removeCacheTree(entryPath, platform))
  )
}

const isReferenced = (references, entryName, version) =>
  references.entryNames.has(entryName) || references.versions.has(version)

/** A finished copy that no worktree uses any more. */
async function pruneCacheEntry(sweep, references, entryPath, info, [entryName, version]) {
  if (
    !references.complete ||
    isReferenced(references, entryName, version) ||
    Number(info.mtimeMs) > sweep.cutoffMs
  ) {
    return RETAINED
  }
  return pruneEntry(
    sweep,
    entryPath,
    'unused',
    async () =>
      (await cacheRootIsUnchanged(sweep)) &&
      !(sweep.platform === 'win32' && (await hasMultipleHardlinks(entryPath))) &&
      (await isStillUnreferenced(sweep, entryName, version)) &&
      (await isSameOldDirectory(entryPath, info, sweep.cutoffMs)) &&
      (await quarantineAndRemove(sweep, entryPath, info))
  )
}

/** Reads the worktrees again: one may have started using the copy since the sweep began. */
async function isStillUnreferenced({ worktrees, refreshWorktrees }, entryName, version) {
  let currentWorktrees = worktrees
  if (refreshWorktrees) {
    try {
      currentWorktrees = await refreshWorktrees()
    } catch {
      return false
    }
  }
  const references = await collectReferencedElectronEntries(currentWorktrees)
  return references.complete && !isReferenced(references, entryName, version)
}

/** Quarantines atomically before deletion so readers never observe a half-removed cache tree. */
async function quarantineAndRemove({ platform, renameEntry }, entryPath, info) {
  const quarantinePath = `${entryPath}.pruning-${process.pid}-${randomUUID()}`
  await renameEntry(entryPath, quarantinePath)
  const quarantined = await lstat(quarantinePath, { bigint: true })
  // A racing publisher may have replaced the entry before rename; restore that rather than deleting it.
  if (
    sameDirectoryIdentity(quarantined, info) &&
    (await removeCacheTree(quarantinePath, platform))
  ) {
    return true
  }
  await renameEntry(quarantinePath, entryPath).catch(() => {})
  return false
}

export async function pruneUnusedSharedElectronDists({
  commonDirectory,
  worktrees,
  refreshWorktrees,
  apply = false,
  minAgeDays = DEFAULT_CACHE_MIN_AGE_DAYS,
  stagingGraceMs = DEFAULT_STAGING_GRACE_MS,
  nowMs = Date.now(),
  platform = process.platform,
  isAlive = isProcessAlive,
  renameEntry = rename,
  report = console.log,
  warn = console.warn
}) {
  if (!Number.isFinite(minAgeDays) || minAgeDays < 0) {
    throw new Error('--min-age-days requires a non-negative number')
  }
  const totals = { removed: 0, reclaimedBytes: 0, retained: 0, skipped: 0 }
  const cacheRoot = await descendDirectory(commonDirectory, CACHE_ROOT_SEGMENTS)
  if (!cacheRoot) {
    return totals
  }
  const dirEntries = await readdir(cacheRoot, { withFileTypes: true })
  const references = await collectReferencedElectronEntries(worktrees)
  const sweep = {
    commonDirectory,
    cacheRoot,
    worktrees,
    refreshWorktrees,
    apply,
    platform,
    cutoffMs: nowMs - minAgeDays * DAY_MS,
    stagingCutoffMs: nowMs - stagingGraceMs,
    isAlive,
    renameEntry,
    report,
    warn
  }

  for (const entry of dirEntries) {
    const entryPath = path.join(cacheRoot, entry.name)
    let info
    try {
      info = await lstat(entryPath, { bigint: true })
    } catch (error) {
      if (error?.code === 'ENOENT') {
        continue
      }
      throw error
    }
    if (!info.isDirectory() || info.isSymbolicLink()) {
      continue
    }

    const stagingMatch = STAGING_ENTRY_PATTERN.exec(entry.name)
    const cacheMatch = stagingMatch ? null : CACHE_ENTRY_PATTERN.exec(entry.name)
    if (!stagingMatch && !cacheMatch) {
      continue
    }
    const { outcome, bytes } = stagingMatch
      ? await pruneStagingEntry(sweep, entryPath, info, stagingMatch)
      : await pruneCacheEntry(sweep, references, entryPath, info, cacheMatch)
    totals[outcome] += 1
    totals.reclaimedBytes += bytes
  }

  return totals
}
