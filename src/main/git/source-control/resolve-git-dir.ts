import { readFile, stat } from 'node:fs/promises'
import * as path from 'node:path'
import {
  resolveGitMetadataPath,
  resolveWorktreeHostPath
} from '../../../shared/git/metadata/git-metadata-path'
import { parseGitdirMarkerPayload } from '../../../shared/git/metadata/gitdir-marker-payload'
import type { GitRuntimeOptions } from '../command-runner/git-runtime-options'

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

/** Walk up from `startPath` (including subdirectories) to locate an enclosing checkout's gitdir and commondir. */
export async function findEnclosingGitDir(
  startPath: string,
  options: Pick<GitRuntimeOptions, 'wslDistro'> = {}
): Promise<{ worktreeRoot: string; gitDir: string; commonDir: string } | null> {
  const hostStart = resolveWorktreeHostPath(startPath, options)
  if (!hostStart) {
    return null
  }
  let current = path.resolve(hostStart)
  for (let depth = 0; depth < 64; depth += 1) {
    const dotGitPath = path.join(current, '.git')
    try {
      const dotGitStat = await stat(dotGitPath)
      let gitDir: string | null = null
      if (dotGitStat.isDirectory()) {
        gitDir = dotGitPath
      } else if (dotGitStat.isFile()) {
        const marker = parseGitdirMarkerPayload(await readFile(dotGitPath, 'utf-8'))
        gitDir = marker ? (resolveGitMetadataPath(current, marker, options) ?? null) : null
      }
      if (gitDir) {
        const headStat = await stat(path.join(gitDir, 'HEAD')).catch(() => null)
        if (headStat?.isFile()) {
          const commonDir = await resolveGitCommonDir(gitDir)
          return { worktreeRoot: current, gitDir, commonDir }
        }
      }
    } catch {
      // Not at this level; walk up.
    }
    const parent = path.dirname(current)
    if (parent === current) {
      break
    }
    current = parent
  }
  return null
}

/** Linked worktrees name their shared object store in `commondir`; a main gitdir is its own. */
export async function resolveGitCommonDir(gitDir: string): Promise<string> {
  try {
    const entry = (await readFile(path.join(gitDir, 'commondir'), 'utf-8')).trim()
    return entry ? path.resolve(gitDir, entry) : gitDir
  } catch (error) {
    const code = (error as NodeJS.ErrnoException | null)?.code
    if (code === 'ENOENT' || code === 'ENOTDIR') {
      return gitDir
    }
    throw error
  }
}
