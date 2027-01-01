import type { Stats } from 'node:fs'
import { lstat, readFile, realpath, stat } from 'node:fs/promises'
import * as path from 'node:path'
import {
  resolveGitMetadataPath,
  resolveWorktreeHostPath
} from '../../../shared/git/metadata/git-metadata-path'
import { parseGitdirMarkerPayload } from '../../../shared/git/metadata/gitdir-marker-payload'
import type { GitRuntimeOptions } from '../command-runner/git-runtime-options'
import { isDefinitiveAbsence } from '../../../shared/errors/definitive-filesystem-absence'

const RELOCATING_GIT_ENV_KEYS = [
  'GIT_DIR',
  'GIT_COMMON_DIR',
  'GIT_WORK_TREE',
  'GIT_INDEX_FILE',
  'GIT_CEILING_DIRECTORIES',
  'GIT_OBJECT_DIRECTORY',
  'GIT_ALTERNATE_OBJECT_DIRECTORIES',
  'GIT_REPLACE_REF_BASE'
] as const

/** True when Git repository-relocating environment overrides are active. */
export function hasRelocatingGitEnv(env: NodeJS.ProcessEnv = process.env): boolean {
  return RELOCATING_GIT_ENV_KEYS.some((key) => Boolean(env[key]))
}

export async function isValidGitDirectory(dirPath: string): Promise<boolean> {
  const headStat = await stat(path.join(dirPath, 'HEAD')).catch(() => null)
  if (!headStat?.isFile()) {
    return false
  }
  const [objectsStat, commonDirStat, refsStat, reftableStat] = await Promise.all([
    stat(path.join(dirPath, 'objects')).catch(() => null),
    stat(path.join(dirPath, 'commondir')).catch(() => null),
    stat(path.join(dirPath, 'refs')).catch(() => null),
    stat(path.join(dirPath, 'reftable')).catch(() => null)
  ])
  const hasObjects = Boolean(objectsStat?.isDirectory() || commonDirStat?.isFile())
  const hasRefs = Boolean(
    refsStat?.isDirectory() || reftableStat?.isDirectory() || commonDirStat?.isFile()
  )
  return hasObjects && hasRefs
}

export async function resolveGitDir(
  worktreePath: string,
  options: Pick<GitRuntimeOptions, 'wslDistro'> = {}
): Promise<string> {
  // Translate guest paths before Node reads or resolves relative pointers in the Win32 namespace.
  const hostWorktreePath = resolveWorktreeHostPath(worktreePath, options) ?? worktreePath
  const dotGitPath = path.join(hostWorktreePath, '.git')

  try {
    const gitDir = parseGitdirMarkerPayload(await readFile(dotGitPath, 'utf-8'))
    if (gitDir) {
      return resolveGitMetadataPath(hostWorktreePath, gitDir, options) ?? dotGitPath
    }
  } catch {}

  return dotGitPath
}

/** Git status prints `(detached)` both for a detached HEAD and for a branch with that name; only HEAD tells them apart. */
export async function readBranchNamedDetached(
  worktreePath: string,
  options: Pick<GitRuntimeOptions, 'wslDistro'> = {}
): Promise<'(detached)' | null> {
  const gitDir = await resolveGitDir(worktreePath, options)
  const head = await readFile(path.join(gitDir, 'HEAD'), 'utf-8').catch(() => '')
  return head.trim() === 'ref: refs/heads/(detached)' ? '(detached)' : null
}

/**
 * Walk up from `startPath`'s physical path to locate an enclosing checkout or bare repository.
 * Stops immediately (returning null) on a broken `.git` marker so an outer repo is never misattributed.
 */
export async function findEnclosingGitDir(
  startPath: string,
  options: Pick<GitRuntimeOptions, 'wslDistro'> = {}
): Promise<{ worktreeRoot: string; gitDir: string; commonDir: string } | null> {
  if (hasRelocatingGitEnv()) {
    return null
  }
  const hostStart = resolveWorktreeHostPath(startPath, options)
  if (!hostStart) {
    return null
  }
  let current: string
  try {
    current = await realpath(hostStart)
  } catch {
    return null
  }
  for (let depth = 0; depth < 64; depth += 1) {
    const dotGitPath = path.join(current, '.git')
    let dotGitStat: Stats | null = null
    try {
      dotGitStat = await stat(dotGitPath)
    } catch (error) {
      if (!isDefinitiveAbsence(error)) {
        return null
      }
    }
    if (dotGitStat) {
      let gitDir: string | null = null
      if (dotGitStat.isDirectory()) {
        gitDir = dotGitPath
      } else if (dotGitStat.isFile()) {
        try {
          const marker = parseGitdirMarkerPayload(await readFile(dotGitPath, 'utf-8'))
          gitDir = marker ? (resolveGitMetadataPath(current, marker, options) ?? null) : null
        } catch {
          return null
        }
      }
      if (!gitDir || !(await isValidGitDirectory(gitDir))) {
        return null
      }
      try {
        const commonDir = await resolveGitCommonDir(gitDir)
        return { worktreeRoot: current, gitDir, commonDir }
      } catch {
        return null
      }
    }
    if (await isValidGitDirectory(current)) {
      try {
        const commonDir = await resolveGitCommonDir(current)
        return { worktreeRoot: current, gitDir: current, commonDir }
      } catch {
        return null
      }
    }
    const parent = path.dirname(current)
    if (parent === current) {
      break
    }
    current = parent
  }
  return null
}

/** True only when no folder up to the filesystem root holds a `.git` or, like a bare repository, a `HEAD`. */
export async function isProvenOutsideGitRepository(startPath: string): Promise<boolean> {
  if (hasRelocatingGitEnv()) {
    return false
  }
  try {
    let current = await realpath(startPath)
    while (
      (await isAbsent(path.join(current, '.git'))) &&
      (await isAbsent(path.join(current, 'HEAD')))
    ) {
      const parent = path.dirname(current)
      if (parent === current) {
        return true
      }
      current = parent
    }
  } catch {
    // An unreadable folder proves nothing.
  }
  return false
}

async function isAbsent(entryPath: string): Promise<boolean> {
  try {
    // Not stat: the HEAD of an unborn branch can be a symlink without a target.
    await lstat(entryPath)
    return false
  } catch (error) {
    if (isDefinitiveAbsence(error)) {
      return true
    }
    throw error
  }
}

/** Linked worktrees name their shared object store in `commondir`; a main gitdir is its own. */
export async function resolveGitCommonDir(gitDir: string): Promise<string> {
  try {
    const entry = (await readFile(path.join(gitDir, 'commondir'), 'utf-8')).trim()
    return entry ? path.resolve(gitDir, entry) : gitDir
  } catch (error) {
    if (isDefinitiveAbsence(error)) {
      return gitDir
    }
    throw error
  }
}
