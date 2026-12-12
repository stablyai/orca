import { randomUUID } from 'node:crypto'
import { readdirSync, statSync } from 'node:fs'
import { chmod, lstat, readdir, readFile, rename, rm, stat } from 'node:fs/promises'
import path from 'node:path'
import { isProcessAlive } from '../development/remote-session-cleanup/remote-agent-session-process-cleanup.mjs'

export const DAY_MS = 24 * 60 * 60 * 1000
export const DEFAULT_CACHE_MIN_AGE_DAYS = 7
export const DEFAULT_STAGING_GRACE_MS = 60 * 60 * 1000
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
  const cacheRoot = await descendDirectory(commonDirectory, ['orca-cache', 'electron'])
  if (!cacheRoot) {
    return { removed: 0, reclaimedBytes: 0, retained: 0, skipped: 0 }
  }
  const dirEntries = await readdir(cacheRoot, { withFileTypes: true })
  const references = await collectReferencedElectronEntries(worktrees)
  const cutoffMs = nowMs - minAgeDays * DAY_MS
  const stagingCutoffMs = nowMs - stagingGraceMs
  let removed = 0
  let reclaimedBytes = 0
  let retained = 0
  let skipped = 0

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
    if (stagingMatch) {
      const kind = stagingMatch[4]
      const pid = Number(stagingMatch[5])
      if (isAlive(pid) || Number(info.mtimeMs) > stagingCutoffMs) {
        retained += 1
        continue
      }
      if (platform === 'win32') {
        const hardlinks = await checkMultipleHardlinksSafe(entryPath, warn)
        if (hardlinks.status === 'error') {
          skipped += 1
          continue
        }
        if (hardlinks.multiple) {
          retained += 1
          continue
        }
      }
      const size = measureTreeBytes(entryPath)
      if (!apply) {
        report(
          `would prune  ${entryPath}  ${(size / 1024 ** 3).toFixed(2)} GiB  (abandoned ${kind})`
        )
        removed += 1
        reclaimedBytes += size
        continue
      }
      try {
        if ((await descendDirectory(commonDirectory, ['orca-cache', 'electron'])) !== cacheRoot) {
          retained += 1
          continue
        }
        const current = await lstat(entryPath, { bigint: true })
        if (!sameDirectoryIdentity(current, info) || Number(current.mtimeMs) > stagingCutoffMs) {
          retained += 1
          continue
        }
        if (!(await removeCacheTree(entryPath, platform))) {
          retained += 1
          continue
        }
        report(`pruned  ${entryPath}  ${(size / 1024 ** 3).toFixed(2)} GiB  (abandoned ${kind})`)
        removed += 1
        reclaimedBytes += size
      } catch (error) {
        warn(
          `skip prune  ${entryPath}  (${error instanceof Error ? error.message : String(error)})`
        )
        skipped += 1
      }
      continue
    }

    const cacheMatch = CACHE_ENTRY_PATTERN.exec(entry.name)
    if (!cacheMatch) {
      continue
    }
    if (!references.complete) {
      retained += 1
      continue
    }
    const version = cacheMatch[1]
    if (
      references.entryNames.has(entry.name) ||
      references.versions.has(version) ||
      Number(info.mtimeMs) > cutoffMs
    ) {
      retained += 1
      continue
    }
    if (platform === 'win32') {
      const hardlinks = await checkMultipleHardlinksSafe(entryPath, warn)
      if (hardlinks.status === 'error') {
        skipped += 1
        continue
      }
      if (hardlinks.multiple) {
        retained += 1
        continue
      }
    }

    const size = measureTreeBytes(entryPath)
    if (!apply) {
      report(`would prune  ${entryPath}  ${(size / 1024 ** 3).toFixed(2)} GiB  (unused)`)
      removed += 1
      reclaimedBytes += size
      continue
    }
    try {
      if ((await descendDirectory(commonDirectory, ['orca-cache', 'electron'])) !== cacheRoot) {
        retained += 1
        continue
      }
      if (platform === 'win32' && (await hasMultipleHardlinks(entryPath))) {
        retained += 1
        continue
      }
      let currentWorktrees = worktrees
      if (refreshWorktrees) {
        try {
          currentWorktrees = await refreshWorktrees()
        } catch {
          retained += 1
          continue
        }
      }
      const freshReferences = await collectReferencedElectronEntries(currentWorktrees)
      if (
        !freshReferences.complete ||
        freshReferences.entryNames.has(entry.name) ||
        freshReferences.versions.has(version)
      ) {
        retained += 1
        continue
      }
      const current = await lstat(entryPath, { bigint: true })
      if (!sameDirectoryIdentity(current, info) || Number(current.mtimeMs) > cutoffMs) {
        retained += 1
        continue
      }
      // Quarantine atomically before deletion so readers never observe a half-removed cache tree.
      const quarantinePath = `${entryPath}.pruning-${process.pid}-${randomUUID()}`
      await renameEntry(entryPath, quarantinePath)
      const quarantined = await lstat(quarantinePath, { bigint: true })
      if (!sameDirectoryIdentity(quarantined, info)) {
        // A racing publisher replaced the entry before rename; restore it rather than deleting it.
        await renameEntry(quarantinePath, entryPath).catch(() => {})
        retained += 1
        continue
      }
      if (!(await removeCacheTree(quarantinePath, platform))) {
        await renameEntry(quarantinePath, entryPath).catch(() => {})
        retained += 1
        continue
      }
      report(`pruned  ${entryPath}  ${(size / 1024 ** 3).toFixed(2)} GiB  (unused)`)
      removed += 1
      reclaimedBytes += size
    } catch (error) {
      warn(`skip prune  ${entryPath}  (${error instanceof Error ? error.message : String(error)})`)
      skipped += 1
    }
  }

  return { removed, reclaimedBytes, retained, skipped }
}
