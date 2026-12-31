import { stat, statfs } from 'node:fs/promises'
import { dirname } from 'node:path'
import { isDefinitiveAbsence } from '#shared/errors/definitive-filesystem-absence'
import type { Repo } from '#shared/repository/repo-types'
import { computeWorktreePathAsync, getWorktreePathSettings } from '../paths/worktree-logic'
import type { WorktreePathSettings } from '../paths/worktree-path-settings'
import { requireMove, type MoveGit } from './move-git'

const BLOCK = 4096

/** What a checkout of the tree takes in disk blocks, with an eighth more for CRLF line endings. */
export async function readTreeBytes(git: MoveGit, tree: string) {
  let bytes = 0
  await git.records(['ls-tree', '-r', '-l', '-z', tree], (record) => {
    const size = Number(/^\S+ blob \S+ +(\d+)\t/.exec(record)?.[1] ?? 0)
    bytes += Math.ceil((size * 1.125) / BLOCK) * BLOCK
  })
  return bytes
}

/** The folder a new workspace goes into, which can be on another disk than the root. */
export async function moveWorkspaceParent(repo: Repo, settings: WorktreePathSettings) {
  const paths = getWorktreePathSettings(repo, settings)
  return dirname(await computeWorktreePathAsync('move', repo.path, paths))
}

/** Refuses with `disk` unless everything fits, added up for each disk. */
export async function requireMoveSpace(needs: { path: string; bytes: number }[]) {
  const disks = new Map<number, { path: string; bytes: number }>()
  for (const { path, bytes } of needs) {
    const place = await existingFolder(path)
    const disk = disks.get(place.dev) ?? { path: place.path, bytes: 0 }
    disks.set(place.dev, { ...disk, bytes: disk.bytes + bytes })
  }
  for (const { path, bytes } of disks.values()) {
    const disk = await statfs(path)
    requireMove(disk.bavail * disk.bsize >= bytes, 'disk')
  }
}

async function existingFolder(path: string): Promise<{ path: string; dev: number }> {
  try {
    return { path, dev: (await stat(path)).dev }
  } catch (error) {
    if (!isDefinitiveAbsence(error) || dirname(path) === path) {
      throw error
    }
    return existingFolder(dirname(path))
  }
}
