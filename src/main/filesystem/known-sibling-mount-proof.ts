// A missing folder proves deletion only on a mounted volume. A bare mount point can hold files, so
// only a known worktree or repo present beside the folder proves its volume is mounted.

import { lstat, stat } from 'node:fs/promises'
import { dirname, resolve } from 'node:path'
import { errnoCodeOrUnknown } from '#shared/errors/errno-code'
import { isWslBackedPath } from '../wsl/filesystem/wsl-mapped-drive-last-known'

/** Drive paths on Windows, absolute paths elsewhere; WSL and network shares can report ENOENT for live folders. */
export function isProbeableLocalPath(path: string): boolean {
  // A drive mapped into WSL is a WSL share: a probe boots its stopped distro.
  return process.platform === 'win32'
    ? /^[A-Za-z]:[\\/]/.test(path) && !isWslBackedPath(path)
    : path.startsWith('/')
}

/** lstat, and only ENOENT: a dangling link to an ejected volume or an I/O error is not a deleted folder. */
export function isPathMissing(path: string): Promise<boolean> {
  return lstat(path).then(
    () => false,
    (error: unknown) => errnoCodeOrUnknown(error) === 'ENOENT'
  )
}

/** Missing from a folder that still exists; a missing parent can be an unmounted volume. */
export async function isDeletedFromExistingFolder(path: string): Promise<boolean> {
  return (
    isProbeableLocalPath(path) && (await isPathMissing(path)) && (await isDirectory(dirname(path)))
  )
}

export type LocalWorktreeGoneProbe = (repoPath: string, worktreePath: string) => Promise<boolean>

/**
 * A worktree is gone only if its folder is missing, its repo is reachable and a known sibling
 * proves its volume mounted. Each parent folder's siblings are scanned once per probe.
 */
export function createLocalWorktreeGoneProbe(
  knownPaths: () => Iterable<string>
): LocalWorktreeGoneProbe {
  let knownByParent: Map<string, string[]> | undefined
  const proofByParent = new Map<string, Promise<string | null>>()
  const isVolumeMounted = async (worktreePath: string): Promise<boolean> => {
    const parentKey = parentFolderKey(worktreePath)
    let proof = proofByParent.get(parentKey)
    if (!proof) {
      knownByParent ??= groupPathsByParentFolder(knownPaths())
      proof = findRealSibling(knownByParent.get(parentKey) ?? [])
      proofByParent.set(parentKey, proof)
    }
    // Re-probe the proving sibling every call: one lstat keeps the proof current without rescanning siblings.
    const sibling = await proof
    return sibling !== null && (await isRealDirectory(sibling))
  }
  return async (repoPath, worktreePath) => {
    // Probing a WSL-backed repo boots its stopped distro.
    if (isWslBackedPath(repoPath) || !isProbeableLocalPath(worktreePath)) {
      return false
    }
    if (!(await isPathMissing(worktreePath))) {
      return false
    }
    const [repoReachable, volumeMounted] = await Promise.all([
      isDirectory(repoPath),
      isVolumeMounted(worktreePath)
    ])
    return repoReachable && volumeMounted
  }
}

/** No case folding: on a case-sensitive volume a differently-cased parent is another folder. */
function parentFolderKey(path: string): string {
  return resolve(dirname(path))
}

function groupPathsByParentFolder(paths: Iterable<string>): Map<string, string[]> {
  const byParent = new Map<string, string[]>()
  for (const path of paths) {
    const key = parentFolderKey(path)
    const siblings = byParent.get(key)
    if (siblings) {
      siblings.push(path)
    } else {
      byParent.set(key, [path])
    }
  }
  return byParent
}

/** lstat: a symlinked sibling can point at another, still-mounted volume. */
async function findRealSibling(siblings: readonly string[]): Promise<string | null> {
  const found = await Promise.all(siblings.map(isRealDirectory))
  return siblings[found.indexOf(true)] ?? null
}

function isRealDirectory(path: string): Promise<boolean> {
  return lstat(path).then(
    (info) => info.isDirectory(),
    () => false
  )
}

function isDirectory(path: string): Promise<boolean> {
  return stat(path).then(
    (info) => info.isDirectory(),
    () => false
  )
}
