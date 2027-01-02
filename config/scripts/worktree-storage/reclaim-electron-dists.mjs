#!/usr/bin/env node

// Migrate worktree-local Electron distributions to the shared cache and prune unused cache entries.

import { randomUUID } from 'node:crypto'
import {
  accessSync,
  constants,
  existsSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync
} from 'node:fs'
import { rename } from 'node:fs/promises'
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
import {
  DEFAULT_CACHE_MIN_AGE_DAYS,
  DEFAULT_STAGING_GRACE_MS,
  measureTreeBytes,
  pruneUnusedSharedElectronDists
} from './prune-shared-electron-cache.mjs'

export { pruneUnusedSharedElectronDists }

function canonicalPath(targetPath) {
  try {
    return realpathSync(targetPath)
  } catch {
    return path.resolve(targetPath)
  }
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

/** The Electron a worktree has installed for this computer, or null when there is none to read. */
function readInstalledDist(worktree) {
  const electronPackageDir = path.join(worktree, 'node_modules', 'electron')
  const distPath = path.join(electronPackageDir, 'dist')
  if (!existsSync(path.join(electronPackageDir, 'package.json')) || !existsSync(distPath)) {
    return null
  }
  if (statSync(distPath, { throwIfNoEntry: false })?.isDirectory() !== true) {
    return null
  }
  try {
    const { version } = JSON.parse(
      readFileSync(path.join(electronPackageDir, 'package.json'), 'utf8')
    )
    const platformPath = getElectronPlatformPath(process.platform)
    return { electronPackageDir, distPath, version, platformPath }
  } catch {
    return null
  }
}

function isWritableDirectory(directory) {
  try {
    // Elevated POSIX users can pass W_OK even when the install is deliberately read-only.
    if (process.platform !== 'win32' && (statSync(directory).mode & 0o222) === 0) {
      return false
    }
    accessSync(directory, constants.W_OK)
    return true
  } catch {
    return false
  }
}

/** Makes one worktree use the shared copy, or says what it would do; adds the result to `totals`. */
function shareWorktreeDist(worktree, { apply, report, warn }, totals) {
  const installed = readInstalledDist(worktree)
  if (!installed) {
    return
  }
  const { electronPackageDir, distPath, version, platformPath } = installed
  if (!isUsableElectronDist(distPath, version, platformPath)) {
    report(`skip  ${worktree}  (dist is not a complete Electron ${version})`)
    totals.skipped += 1
    return
  }
  const entry = resolveSharedElectronDistEntry({
    repoRoot: worktree,
    electronPackageDir,
    version,
    targetPlatform: process.platform,
    targetArch: process.arch
  })
  if (entry === null || hasAdoptedSharedElectronDist(entry)) {
    return
  }
  if (!isWritableDirectory(electronPackageDir)) {
    report(`skip  ${worktree}  (Electron package directory is not writable)`)
    totals.skipped += 1
    return
  }

  const size = measureTreeBytes(distPath)
  if (!apply) {
    report(`would share  ${worktree}  ${(size / 1024 ** 3).toFixed(2)} GiB  (${version})`)
    totals.reclaimed += size
    totals.converted += 1
    return
  }
  try {
    const identity = { version, platformPath }
    if (!existsSync(entry.entryPath)) {
      seedSharedCache(worktree, distPath, entry, identity, { report, warn }, totals)
    } else if (adoptInto(distPath, entry, identity)) {
      recordAdoptedSharedElectronDist(entry, writeFileSync)
      totals.reclaimed += size
      totals.converted += 1
      report(`shared  ${worktree}  ${(size / 1024 ** 3).toFixed(2)} GiB logical file data`)
    } else {
      warn(`skip  ${worktree}  (shared Electron copy could not be prepared)`)
      totals.skipped += 1
    }
  } catch (error) {
    // A worktree that fails is left exactly as it was; it still has its own working dist.
    warn(`skip  ${worktree}  (${error instanceof Error ? error.message : String(error)})`)
    totals.skipped += 1
  }
}

/** The first worktree with this Electron gives its copy to the cache, so nothing is reclaimed yet. */
function seedSharedCache(worktree, distPath, entry, identity, { report, warn }, totals) {
  if (publishSharedElectronDist(distPath, entry, identity)) {
    recordAdoptedSharedElectronDist(entry, writeFileSync)
    report(`seeded  ${worktree}  -> ${entry.entryPath}`)
    totals.converted += 1
  } else {
    warn(`skip  ${worktree}  (shared Electron cache could not be prepared)`)
    totals.skipped += 1
  }
}

function reportTotals({ converted, reclaimed, skipped }, pruned, { apply, report }) {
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

  const totals = { converted: 0, reclaimed: 0, skipped: 0 }
  for (const worktree of worktrees) {
    if (!isExcluded(worktree)) {
      shareWorktreeDist(worktree, { apply, report, warn }, totals)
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

  reportTotals(totals, pruned, { apply, report })

  const { converted, reclaimed, skipped } = totals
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
