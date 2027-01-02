import { readdir, stat } from 'node:fs/promises'
import { join, resolve, sep } from 'node:path'
import { WORKTREE_TRASH_DIR_NAME } from '../removal/worktree-trash'
import {
  classifySpaceReclaimWorktree,
  spaceReclaimIdleDays
} from '#shared/workspace-disk-space/space-reclaim-classify'
import type { SpaceReclaimCandidate } from '#shared/workspace-disk-space/space-reclaim-types'
import { probeSpaceReclaimGit, readSpaceReclaimGitMarker } from './space-reclaim-git-probe'
import { measureLocalFolderBytes } from './space-reclaim-folder-size'
import type { SpaceReclaimPlan } from './space-reclaim-plan'

// Workspace roots hold <project>/<workspace> when nested; deeper folders belong to a checkout.
const MAX_DEPTH = 2

export function spaceReclaimPathKey(path: string): string {
  const resolved = resolve(path)
  return process.platform === 'win32' || process.platform === 'darwin'
    ? resolved.toLowerCase()
    : resolved
}

/** Whether a folder delete would take a git checkout with it: some child folder has a `.git`. */
export async function holdsNestedCheckout(path: string): Promise<boolean> {
  const entries = await readdir(path, { withFileTypes: true }).catch(() => null)
  if (!entries) {
    return true
  }
  for (const entry of entries) {
    if (
      entry.isDirectory() &&
      (await readSpaceReclaimGitMarker(join(path, entry.name))).kind !== 'none'
    ) {
      return true
    }
  }
  return false
}

/** Folders under the workspace roots that hold none of the known checkouts. */
export async function findStrayWorkspaceFolders(
  roots: readonly string[],
  knownPaths: readonly string[]
): Promise<{ path: string; root: string }[]> {
  const known = knownPaths.map(spaceReclaimPathKey)
  const holdsKnown = (key: string): boolean =>
    known.some((path) => path === key || path.startsWith(key.endsWith(sep) ? key : key + sep))
  const strays: { path: string; root: string }[] = []
  const walk = async (root: string, dir: string, depth: number): Promise<void> => {
    const entries = await readdir(dir, { withFileTypes: true }).catch(() => [])
    for (const entry of entries) {
      if (
        !entry.isDirectory() ||
        entry.name.startsWith('.') ||
        entry.name === WORKTREE_TRASH_DIR_NAME
      ) {
        continue
      }
      const path = join(dir, entry.name)
      const key = spaceReclaimPathKey(path)
      if (known.includes(key)) {
        continue
      }
      if (holdsKnown(key) || (depth < MAX_DEPTH && (await holdsNestedCheckout(path)))) {
        if (depth < MAX_DEPTH) {
          await walk(root, path, depth + 1)
        }
      } else {
        strays.push({ path, root })
      }
    }
  }
  for (const root of roots) {
    const key = spaceReclaimPathKey(root)
    // A root with no checkout of Orca's at all may be someone else's folder; read one level only.
    await walk(root, root, holdsKnown(key) || known.includes(key) ? 1 : MAX_DEPTH)
  }
  return strays
}

function strayCandidate(
  path: string,
  fields: Pick<SpaceReclaimCandidate, 'group' | 'reason' | 'action'>,
  sizeBytes: number | null,
  changedAt: number,
  now: number
): SpaceReclaimCandidate {
  return {
    id: `folder:${path}`,
    ...fields,
    path,
    displayName: path.split(/[\\/]/).pop() || path,
    sizeBytes,
    idleDays: changedAt > 0 ? spaceReclaimIdleDays(changedAt, now) : null
  }
}

export async function planStrayFolder(
  { path, root }: { path: string; root: string },
  idleDays: number,
  now: number,
  signal?: AbortSignal
): Promise<SpaceReclaimPlan | null> {
  const marker = await readSpaceReclaimGitMarker(path)
  const changedAt = (await stat(path).catch(() => null))?.mtimeMs ?? 0
  // A folder changed within the idle window may be a checkout being made or used right now.
  if (changedAt === 0 || spaceReclaimIdleDays(changedAt, now) < idleDays) {
    return null
  }
  const sizeBytes = await measureLocalFolderBytes(path, signal)
  if (marker.kind === 'none' || marker.kind === 'broken-worktree') {
    if (await holdsNestedCheckout(path)) {
      return null
    }
    return {
      candidate: strayCandidate(
        path,
        {
          group: 'stray-folder',
          reason: marker.kind === 'none' ? 'not-a-worktree' : 'broken-worktree',
          action: 'remove-unmanaged'
        },
        sizeBytes,
        changedAt,
        now
      ),
      removal: { kind: 'folder', path, root, idleDays }
    }
  }
  const git = await probeSpaceReclaimGit(path, signal, { wholeRepo: marker.kind === 'clone' })
  const verdict = classifySpaceReclaimWorktree({
    managed: false,
    isMainWorktree: false,
    git,
    lastActivityAt: changedAt,
    now,
    idleDays
  })
  if (!verdict) {
    return null
  }
  return {
    candidate: strayCandidate(path, verdict, sizeBytes, changedAt, now),
    removal:
      verdict.action === null
        ? { kind: 'none' }
        : marker.kind === 'clone'
          ? { kind: 'clone', path, root, idleDays }
          : { kind: 'git-worktree', worktreePath: path, gitCwd: path }
  }
}
