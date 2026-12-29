import type { Stats } from 'node:fs'
import { readFile, realpath, stat } from 'node:fs/promises'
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

async function inspectGitDirectoryCandidate(
  dirPath: string
): Promise<'valid' | 'invalid' | 'unknown'> {
  try {
    const headStat = await stat(path.join(dirPath, 'HEAD'))
    if (!headStat.isFile()) {
      return 'invalid'
    }
  } catch (error) {
    return isDefinitiveAbsence(error) ? 'invalid' : 'unknown'
  }
  const probe = async (name: string): Promise<'dir' | 'file' | 'absent' | 'unknown'> => {
    try {
      const entry = await stat(path.join(dirPath, name))
      if (entry.isDirectory()) {
        return 'dir'
      }
      if (entry.isFile()) {
        return 'file'
      }
      return 'absent'
    } catch (error) {
      return isDefinitiveAbsence(error) ? 'absent' : 'unknown'
    }
  }
  const [objects, commonDir, refs, reftable] = await Promise.all([
    probe('objects'),
    probe('commondir'),
    probe('refs'),
    probe('reftable')
  ])
  const hasObjects = objects === 'dir' || commonDir === 'file'
  const hasRefs = refs === 'dir' || reftable === 'dir' || commonDir === 'file'
  if (hasObjects && hasRefs) {
    return 'valid'
  }
  if (
    objects === 'unknown' ||
    commonDir === 'unknown' ||
    refs === 'unknown' ||
    reftable === 'unknown'
  ) {
    return 'unknown'
  }
  return 'invalid'
}

export async function isValidGitDirectory(dirPath: string): Promise<boolean> {
  return (await inspectGitDirectoryCandidate(dirPath)) === 'valid'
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

type EnclosingGitDirLocation = {
  worktreeRoot: string
  gitDir: string
  commonDir: string
}

type EnclosingGitDirInspection =
  | { status: 'found'; location: EnclosingGitDirLocation }
  | { status: 'not-a-repo' }
  | { status: 'unknown' }

/**
 * Walk up from `startPath`'s physical path to locate an enclosing checkout or bare repository.
 * Distinguishes a proven walk to the filesystem root with no `.git` (`not-a-repo`) from
 * inconclusive outcomes (`unknown`: relocating env, permission/I/O error, broken `.git`, or depth cap).
 */
export async function inspectEnclosingGitDir(
  startPath: string,
  options: Pick<GitRuntimeOptions, 'wslDistro'> = {}
): Promise<EnclosingGitDirInspection> {
  if (hasRelocatingGitEnv()) {
    return { status: 'unknown' }
  }
  const hostStart = resolveWorktreeHostPath(startPath, options)
  if (!hostStart) {
    return { status: 'unknown' }
  }
  let current: string
  try {
    current = await realpath(hostStart)
  } catch {
    return { status: 'unknown' }
  }
  for (let depth = 0; depth < 64; depth += 1) {
    const dotGitPath = path.join(current, '.git')
    let dotGitStat: Stats | null = null
    try {
      dotGitStat = await stat(dotGitPath)
    } catch (error) {
      if (!isDefinitiveAbsence(error)) {
        return { status: 'unknown' }
      }
    }
    if (dotGitStat) {
      if (dotGitStat.isDirectory()) {
        const candidate = await inspectGitDirectoryCandidate(dotGitPath)
        if (candidate === 'valid') {
          try {
            const commonDir = await resolveGitCommonDir(dotGitPath)
            return {
              status: 'found',
              location: { worktreeRoot: current, gitDir: dotGitPath, commonDir }
            }
          } catch {
            return { status: 'unknown' }
          }
        }
        if (candidate === 'unknown') {
          return { status: 'unknown' }
        }
        // Git ignores a non-repository `.git` directory (e.g. an empty `.git` folder) and keeps walking up.
      } else if (dotGitStat.isFile()) {
        let gitDir: string | null = null
        try {
          const marker = parseGitdirMarkerPayload(await readFile(dotGitPath, 'utf-8'))
          gitDir = marker ? (resolveGitMetadataPath(current, marker, options) ?? null) : null
        } catch {
          return { status: 'unknown' }
        }
        if (!gitDir || (await inspectGitDirectoryCandidate(gitDir)) !== 'valid') {
          return { status: 'unknown' }
        }
        try {
          const commonDir = await resolveGitCommonDir(gitDir)
          return { status: 'found', location: { worktreeRoot: current, gitDir, commonDir } }
        } catch {
          return { status: 'unknown' }
        }
      } else {
        return { status: 'unknown' }
      }
    }
    const bareCandidate = await inspectGitDirectoryCandidate(current)
    if (bareCandidate === 'valid') {
      try {
        const commonDir = await resolveGitCommonDir(current)
        return { status: 'found', location: { worktreeRoot: current, gitDir: current, commonDir } }
      } catch {
        return { status: 'unknown' }
      }
    }
    if (bareCandidate === 'unknown') {
      return { status: 'unknown' }
    }
    const parent = path.dirname(current)
    if (parent === current) {
      return { status: 'not-a-repo' }
    }
    current = parent
  }
  return { status: 'unknown' }
}

/**
 * Walk up from `startPath`'s physical path to locate an enclosing checkout or bare repository.
 * Stops immediately (returning null) on a broken `.git` marker so an outer repo is never misattributed.
 */
export async function findEnclosingGitDir(
  startPath: string,
  options: Pick<GitRuntimeOptions, 'wslDistro'> = {}
): Promise<EnclosingGitDirLocation | null> {
  const inspection = await inspectEnclosingGitDir(startPath, options)
  return inspection.status === 'found' ? inspection.location : null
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
