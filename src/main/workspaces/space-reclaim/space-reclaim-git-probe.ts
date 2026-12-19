import { readFile, stat } from 'node:fs/promises'
import { isAbsolute, join, resolve } from 'node:path'
import { runSpaceReclaimGit } from './space-reclaim-safe-git'
import type { SpaceReclaimGitState } from '../../../shared/workspace-disk-space/space-reclaim-classify'

const UNKNOWN: SpaceReclaimGitState = { dirty: null, unpushedCommits: null }

async function hasStash(path: string, signal?: AbortSignal): Promise<boolean> {
  const { stdout } = await runSpaceReclaimGit(
    ['for-each-ref', '--count=1', 'refs/stash'],
    path,
    signal
  )
  return stdout.trim().length > 0
}

async function hasSubmodules(path: string): Promise<boolean> {
  return stat(join(path, '.gitmodules')).then(
    () => true,
    () => false
  )
}

/**
 * Uncommitted files and commits no remote ref reaches; unknown on any git failure.
 * wholeRepo also counts every ref (branches, tags, notes) and a stash, for deleting a whole clone.
 * A checkout with submodules reads as unknown: their own config could run programs, and
 * skipping them would hide their changes.
 */
export async function probeSpaceReclaimGit(
  path: string,
  signal?: AbortSignal,
  options: { wholeRepo?: boolean } = {}
): Promise<SpaceReclaimGitState> {
  try {
    if (await hasSubmodules(path)) {
      return UNKNOWN
    }
    const status = await runSpaceReclaimGit(
      ['status', '--porcelain=v1', '--untracked-files=normal', '--ignore-submodules=all'],
      path,
      signal
    )
    const refs = options.wholeRepo ? ['HEAD', '--all'] : ['HEAD']
    const ahead = await runSpaceReclaimGit(
      ['rev-list', '--count', ...refs, '--not', '--remotes'],
      path,
      signal
    )
    const count = Number.parseInt(ahead.stdout.trim(), 10)
    const stashed = options.wholeRepo && (await hasStash(path, signal)) ? 1 : 0
    return {
      dirty: status.stdout.trim().length > 0,
      unpushedCommits: Number.isFinite(count) ? count + stashed : null
    }
  } catch {
    return UNKNOWN
  }
}

/** What a folder's `.git` says it is: a linked worktree, a clone, a dead link, or nothing. */
export type SpaceReclaimGitMarker =
  | { kind: 'worktree'; gitDir: string }
  | { kind: 'broken-worktree' }
  | { kind: 'clone' }
  | { kind: 'none' }

export async function readSpaceReclaimGitMarker(path: string): Promise<SpaceReclaimGitMarker> {
  const dotGit = join(path, '.git')
  const info = await stat(dotGit).catch(() => null)
  if (!info) {
    return { kind: 'none' }
  }
  if (info.isDirectory()) {
    return { kind: 'clone' }
  }
  const text = await readFile(dotGit, 'utf8').catch(() => '')
  const match = /^gitdir:\s*(.+)$/m.exec(text)
  if (!match) {
    return { kind: 'broken-worktree' }
  }
  const raw = match[1].trim()
  const gitDir = isAbsolute(raw) ? raw : resolve(path, raw)
  const alive = await stat(gitDir).then(
    (s) => s.isDirectory(),
    () => false
  )
  return alive ? { kind: 'worktree', gitDir } : { kind: 'broken-worktree' }
}
