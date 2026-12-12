#!/usr/bin/env node

// Migrate worktree-local Electron distributions to the shared cache and prune unused cache entries.

import { randomUUID } from 'node:crypto'
import {
  accessSync,
  constants,
  existsSync,
  readFileSync,
  readdirSync,
  realpathSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync
} from 'node:fs'
import { chmod, lstat, readdir, readFile, rename, rm, stat } from 'node:fs/promises'
import path from 'node:path'
import {
  hasAdoptedSharedElectronDist,
  isUsableElectronDist,
  publishSharedElectronDist,
  recordAdoptedSharedElectronDist,
  resolveSharedElectronDistEntry,
  shareElectronDistFromCache
} from '../electron-installation/shared-dist-cache/shared-electron-dist-cache.mjs'
import { getElectronPlatformPath } from '../electron-installation/platform-layout/electron-platform-path.mjs'
import { isProcessAlive } from '../development/remote-session-cleanup/remote-agent-session-process-cleanup.mjs'
import { localRepositoryWorktrees } from './local-repository-worktrees.mjs'

const DAY_MS = 24 * 60 * 60 * 1000
const DEFAULT_CACHE_MIN_AGE_DAYS = 7
const DEFAULT_STAGING_GRACE_MS = 60 * 60 * 1000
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

function canonicalPath(targetPath) {
  try {
    return realpathSync(targetPath)
  } catch {
    return path.resolve(targetPath)
  }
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

/** Apparent size, walked in Node: `du` does not exist on Windows, where it silently reported 0. */
function measure(targetPath) {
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
      total += measure(entryPath)
    } else if (!entry.isSymbolicLink()) {
      total += statSync(entryPath, { throwIfNoEntry: false })?.size ?? 0
    }
  }
  return total
}

/** Swap in a shared copy behind a rename, so an interrupted run never leaves a partial dist. */
function adoptInto(distPath, entry, identity) {
  const stagePath = `${distPath}.reclaim-${process.pid}-${randomUUID()}`
  if (!shareElectronDistFromCache(entry, stagePath, identity)) {
    rmSync(stagePath, { recursive: true, force: true })
    return false
  }
  const previousPath = `${distPath}.previous-${process.pid}-${randomUUID()}`
  renameSync(distPath, previousPath)
  try {
    renameSync(stagePath, distPath)
  } catch (error) {
    renameSync(previousPath, distPath)
    rmSync(stagePath, { recursive: true, force: true })
    throw error
  }
  rmSync(previousPath, { recursive: true, force: true })
  return true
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
      if (platform === 'win32' && (await hasMultipleHardlinks(entryPath))) {
        retained += 1
        continue
      }
      const size = measure(entryPath)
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
    if (platform === 'win32' && (await hasMultipleHardlinks(entryPath))) {
      retained += 1
      continue
    }

    const size = measure(entryPath)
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

export async function reclaimElectronDists({
  repoRoot = process.cwd(),
  apply = false,
  excludeWorktree = null,
  minAgeDays = DEFAULT_CACHE_MIN_AGE_DAYS,
  stagingGraceMs = DEFAULT_STAGING_GRACE_MS,
  nowMs = Date.now(),
  platform = process.platform,
  repository,
  isAlive = isProcessAlive,
  renameEntry = rename,
  report = console.log,
  warn = console.warn
} = {}) {
  if (!Number.isFinite(minAgeDays) || minAgeDays < 0) {
    throw new Error('--min-age-days requires a non-negative number')
  }
  const normalizedExclude = excludeWorktree ? realpathSync(excludeWorktree) : null
  const isExcluded = (worktree) =>
    normalizedExclude !== null && canonicalPath(worktree) === normalizedExclude
  const { commonDirectory, worktrees } = repository ?? (await localRepositoryWorktrees(repoRoot))

  let reclaimed = 0
  let converted = 0
  let skipped = 0

  for (const worktree of worktrees) {
    if (isExcluded(worktree)) {
      continue
    }
    const electronPackageDir = path.join(worktree, 'node_modules', 'electron')
    const distPath = path.join(electronPackageDir, 'dist')
    if (!existsSync(path.join(electronPackageDir, 'package.json')) || !existsSync(distPath)) {
      continue
    }
    if (statSync(distPath, { throwIfNoEntry: false })?.isDirectory() !== true) {
      continue
    }

    let version
    try {
      version = JSON.parse(
        readFileSync(path.join(electronPackageDir, 'package.json'), 'utf8')
      ).version
    } catch {
      continue
    }
    const targetPlatform = process.platform
    const targetArch = process.arch
    let platformPath
    try {
      platformPath = getElectronPlatformPath(targetPlatform)
    } catch {
      continue
    }
    if (!isUsableElectronDist(distPath, version, platformPath)) {
      report(`skip  ${worktree}  (dist is not a complete Electron ${version})`)
      skipped += 1
      continue
    }

    const entry = resolveSharedElectronDistEntry({
      repoRoot: worktree,
      electronPackageDir,
      version,
      targetPlatform,
      targetArch
    })
    if (entry === null) {
      continue
    }
    if (hasAdoptedSharedElectronDist(entry)) {
      continue
    }

    try {
      // Elevated POSIX users can pass W_OK even when the install is deliberately read-only.
      if (process.platform !== 'win32' && (statSync(electronPackageDir).mode & 0o222) === 0) {
        throw new Error('Electron package directory has no write permission bits')
      }
      accessSync(electronPackageDir, constants.W_OK)
    } catch {
      report(`skip  ${worktree}  (Electron package directory is not writable)`)
      skipped += 1
      continue
    }

    const size = measure(distPath)
    if (!apply) {
      report(`would share  ${worktree}  ${(size / 1024 ** 3).toFixed(2)} GiB  (${version})`)
      reclaimed += size
      converted += 1
      continue
    }

    try {
      if (!existsSync(entry.entryPath)) {
        if (publishSharedElectronDist(distPath, entry, { version, platformPath })) {
          recordAdoptedSharedElectronDist(entry, writeFileSync)
          report(`seeded  ${worktree}  -> ${entry.entryPath}`)
          converted += 1
        } else {
          warn(`skip  ${worktree}  (shared Electron cache could not be prepared)`)
          skipped += 1
        }
        continue
      }
      if (adoptInto(distPath, entry, { version, platformPath })) {
        recordAdoptedSharedElectronDist(entry, writeFileSync)
        reclaimed += size
        converted += 1
        report(`shared  ${worktree}  ${(size / 1024 ** 3).toFixed(2)} GiB logical file data`)
      } else {
        warn(`skip  ${worktree}  (shared Electron copy could not be prepared)`)
        skipped += 1
      }
    } catch (error) {
      // A worktree that fails is left exactly as it was; it still has its own working dist.
      warn(`skip  ${worktree}  (${error instanceof Error ? error.message : String(error)})`)
      skipped += 1
    }
  }

  const pruned = await pruneUnusedSharedElectronDists({
    commonDirectory,
    worktrees,
    refreshWorktrees: repository
      ? undefined
      : async () => (await localRepositoryWorktrees(repoRoot)).worktrees,
    apply,
    minAgeDays,
    stagingGraceMs,
    nowMs,
    platform,
    isAlive,
    renameEntry,
    report,
    warn
  })

  report(
    `\n${apply ? 'Shared' : 'Would share'} ${converted} worktree(s); ` +
      `logical file data ~${(reclaimed / 1024 ** 3).toFixed(2)} GiB (shared blocks affect disk savings)` +
      `${skipped > 0 ? `; skipped ${skipped}` : ''}`
  )
  report(
    `${apply ? 'Pruned' : 'Would prune'} ${pruned.removed} unused shared Electron cache entry(s); ` +
      `logical file data ~${(pruned.reclaimedBytes / 1024 ** 3).toFixed(2)} GiB` +
      `${pruned.retained > 0 ? `; retained ${pruned.retained} in-use or recent` : ''}` +
      `${pruned.skipped > 0 ? `; skipped ${pruned.skipped}` : ''}` +
      `${apply ? '' : '\nRe-run with --apply to do it.'}`
  )

  return { converted, reclaimedBytes: reclaimed, skipped, pruned }
}

function parseCliArguments(argv) {
  const options = { apply: false, repoRoot: process.cwd(), excludeWorktree: null }
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index]
    if (arg === '--help' || arg === '-h') {
      options.help = true
    } else if (arg === '--apply') {
      options.apply = true
    } else if (arg === '--repo' || arg === '--exclude-worktree' || arg === '--min-age-days') {
      const value = argv[++index]
      if (!value || value.startsWith('-')) {
        throw new Error(`${arg} requires a value`)
      }
      if (arg === '--repo') {
        options.repoRoot = path.resolve(value)
      } else if (arg === '--exclude-worktree') {
        options.excludeWorktree = path.resolve(value)
      } else {
        options.minAgeDays = Number(value)
      }
    } else {
      throw new Error(`Unknown argument: ${arg}`)
    }
  }
  return options
}

// Guarded so importing this module for tests does not sweep the whole repository.
if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(import.meta.filename)) {
  const options = parseCliArguments(process.argv.slice(2))
  if (options.help) {
    console.log(
      'Usage: node config/scripts/worktree-storage/reclaim-electron-dists.mjs [--apply] [--repo DIRECTORY] [--exclude-worktree DIRECTORY] [--min-age-days 7]'
    )
  } else {
    reclaimElectronDists(options).catch((error) => {
      console.error(error.message)
      process.exitCode = 1
    })
  }
}
