import { lstat, readlink, realpath, rm } from 'node:fs/promises'
import path from 'node:path'
import { parseWslUncPath, toWindowsWslUncPath } from '../../../shared/file-access/wsl-paths'
import type { CheckpointGitTarget } from './git-checkpoint-env'
import { isCaseVariantGitAttributesPath, isGitAttributesPath } from './git-checkpoint-lfs-filters'
import {
  isHostPathContainedIn,
  isSafeWslHostPosixPath,
  resolveContainedHostTarget,
  toHostFsPath
} from './git-checkpoint-path-containment'
import { resolveCheckpointGitCommonDir } from './git-checkpoint-repo-probe'

const MAX_SYMLINK_EXPANSIONS = 40

export type WorktreeRootBounds = {
  realTopLevel: string
  realCommonDir: string | null
}

export type SymlinkChainInfo = {
  finalPath: string
  exists: boolean
  symlinkHops: string[]
}

export function fsErrorCode(error: unknown): unknown {
  return typeof error === 'object' && error !== null && 'code' in error ? error.code : undefined
}

export function isAbsentFsError(error: unknown): boolean {
  const code = fsErrorCode(error)
  return code === 'ENOENT' || code === 'ENOTDIR'
}

export function canonicalGitAttributesIndexPath(relPath: string): string {
  return relPath.replace(/(^|\/)\.gitattributes$/i, '$1.gitattributes')
}

export async function statIfPresent(hostPath: string) {
  try {
    return await lstat(hostPath, { bigint: true })
  } catch (error) {
    if (isAbsentFsError(error)) {
      return null
    }
    throw error
  }
}

/** True for `.gitattributes`, or a case-variant (e.g. `.GitAttributes`) only when both names share the same inode on a case-insensitive filesystem. */
export async function isEffectiveGitAttributesPath(
  baseDir: string,
  relPath: string,
  wslDistro: string | undefined
): Promise<boolean> {
  if (isGitAttributesPath(relPath)) {
    return true
  }
  if (!isCaseVariantGitAttributesPath(relPath)) {
    return false
  }
  const indexPath = canonicalGitAttributesIndexPath(relPath)
  const resolved = resolveContainedHostTarget(baseDir, relPath, wslDistro)
  const canonicalResolved = resolveContainedHostTarget(baseDir, indexPath, wslDistro)
  if (!resolved || !canonicalResolved) {
    return false
  }
  const [info, canonicalInfo] = await Promise.all([
    statIfPresent(resolved.hostPath),
    statIfPresent(canonicalResolved.hostPath)
  ])
  return Boolean(
    info && canonicalInfo && info.dev === canonicalInfo.dev && info.ino === canonicalInfo.ino
  )
}

export function assertSafeWslPosixPath(linuxPath: string, wslDistro: string, label: string): void {
  if (
    !isSafeWslHostPosixPath(linuxPath) ||
    parseWslUncPath(toWindowsWslUncPath(linuxPath, wslDistro))?.linuxPath !== linuxPath
  ) {
    throw new Error(`Cannot restore checkpoint: unsafe WSL ${label} path "${linuxPath}".`)
  }
}

async function canonicalizeParent(hostPath: string): Promise<string> {
  const dir = path.dirname(hostPath)
  return realpath(dir).catch(() => dir)
}

/** Walk path segments hop-by-hop (without lexically collapsing `symlink/..`) so every intermediate symlink hop is inspected. */
export async function inspectSymlinkChain(
  hostPath: string,
  wslDistro: string | undefined
): Promise<SymlinkChainInfo> {
  const initial = path.parse(hostPath).root ? hostPath : path.resolve(hostPath)
  const initialParsed = path.parse(initial)
  let root = initialParsed.root
  let resolvedSegments: string[] = []
  let pending = initial
    .slice(root.length)
    .split(/[\\/]+/)
    .filter((segment) => segment.length > 0)
  const symlinkHops: string[] = []
  let expansions = 0

  while (pending.length > 0) {
    const segment = pending.shift()!
    if (segment === '.') {
      continue
    }
    if (segment === '..') {
      resolvedSegments.pop()
      continue
    }
    const prefix = path.join(root, ...resolvedSegments, segment)
    let info: Awaited<ReturnType<typeof lstat>>
    try {
      info = await lstat(prefix)
    } catch (error) {
      if (isAbsentFsError(error)) {
        const existingDir = await canonicalizeParent(prefix)
        return {
          finalPath: path.resolve(existingDir, segment, ...pending),
          exists: false,
          symlinkHops
        }
      }
      throw error
    }
    if (info.isSymbolicLink()) {
      expansions++
      if (expansions > MAX_SYMLINK_EXPANSIONS) {
        throw new Error(`Cannot restore checkpoint: too many symbolic links resolving ${hostPath}`)
      }
      const hopDir = await canonicalizeParent(prefix)
      symlinkHops.push(path.join(hopDir, segment))
      const rawTarget = await readlink(prefix)
      let targetRoot: string | null = null
      let targetParts: string[]
      if (wslDistro && process.platform === 'win32' && rawTarget.startsWith('/')) {
        assertSafeWslPosixPath(rawTarget, wslDistro, 'attributes symlink target')
        const uncTarget = toWindowsWslUncPath(rawTarget, wslDistro)
        const parsedTarget = path.parse(uncTarget)
        targetRoot = parsedTarget.root
        targetParts = uncTarget
          .slice(targetRoot.length)
          .split(/[\\/]+/)
          .filter(Boolean)
      } else {
        const parsedTarget = path.parse(rawTarget)
        if (parsedTarget.root) {
          targetRoot = parsedTarget.root
          targetParts = rawTarget
            .slice(targetRoot.length)
            .split(/[\\/]+/)
            .filter(Boolean)
        } else {
          targetParts = rawTarget.split(/[\\/]+/).filter(Boolean)
        }
      }
      if (targetRoot !== null) {
        root = targetRoot
        resolvedSegments = []
      }
      pending = [...targetParts, ...pending]
      continue
    }
    resolvedSegments.push(segment)
  }

  const current = path.join(root, ...resolvedSegments)
  const finalPath = await realpath(current).catch((error) => {
    if (isAbsentFsError(error)) {
      return current
    }
    throw error
  })
  return { finalPath, exists: true, symlinkHops }
}

/** True iff the innermost enclosing boundary across all worktree roots and git dirs is a mutable worktree (not `.git` or a common dir). */
export function isPathInAnyMutableWorktree(
  roots: readonly WorktreeRootBounds[],
  candidateHostPath: string
): boolean {
  let bestLen = -1
  let bestIsWorktree = false
  for (const root of roots) {
    const boundaries: [string, boolean, boolean][] = [
      [root.realTopLevel, true, true],
      [path.join(root.realTopLevel, '.git'), false, false]
    ]
    if (root.realCommonDir) {
      boundaries.push([root.realCommonDir, false, false])
    }
    for (const [boundary, isWorktree, strict] of boundaries) {
      if (
        (strict && candidateHostPath === boundary) ||
        !isHostPathContainedIn(boundary, candidateHostPath)
      ) {
        continue
      }
      if (boundary.length > bestLen || (boundary.length === bestLen && !isWorktree)) {
        bestLen = boundary.length
        bestIsWorktree = isWorktree
      }
    }
  }
  return bestLen !== -1 && bestIsWorktree
}

/** Refuse restore before mutation if `.git/info/attributes` (or any symlink hop) resolves into a mutable worktree. */
export async function guardGitInfoAttributes(input: {
  topTarget: CheckpointGitTarget
  realTopLevel: string
  wslDistro: string | undefined
  localCommonDir: string | null
  extraWorktreeRoots?: readonly WorktreeRootBounds[]
}): Promise<{ realCommonDir: string | null; policyFiles: string[] }> {
  const gitCommonDir = input.wslDistro
    ? await resolveCheckpointGitCommonDir(input.topTarget)
    : (input.localCommonDir ?? (await resolveCheckpointGitCommonDir(input.topTarget)))
  if (!gitCommonDir) {
    return { realCommonDir: null, policyFiles: [] }
  }
  const infoAttrsGitPath = input.wslDistro
    ? path.posix.join(gitCommonDir, 'info', 'attributes')
    : path.join(gitCommonDir, 'info', 'attributes')
  if (input.wslDistro) {
    assertSafeWslPosixPath(gitCommonDir, input.wslDistro, '.git common dir')
    assertSafeWslPosixPath(infoAttrsGitPath, input.wslDistro, '.git/info/attributes')
  }
  const commonDirHost = toHostFsPath(gitCommonDir, input.wslDistro)
  const infoAttrsHost = toHostFsPath(infoAttrsGitPath, input.wslDistro)
  const realCommonDir = await realpath(commonDirHost).catch((error) => {
    if (isAbsentFsError(error)) {
      return path.resolve(commonDirHost)
    }
    throw error
  })
  const chain = await inspectSymlinkChain(infoAttrsHost, input.wslDistro)
  const allRoots: WorktreeRootBounds[] = [
    { realTopLevel: input.realTopLevel, realCommonDir },
    ...(input.extraWorktreeRoots ?? [])
  ]
  for (const checked of [...chain.symlinkHops, chain.finalPath]) {
    if (isPathInAnyMutableWorktree(allRoots, checked)) {
      throw new Error(
        'Cannot restore checkpoint: .git/info/attributes points inside the workspace and could be modified by restore.'
      )
    }
  }
  const policyFiles = [
    ...new Set([infoAttrsHost, ...chain.symlinkHops, ...(chain.exists ? [chain.finalPath] : [])])
  ]
  return { realCommonDir, policyFiles }
}

/** Allocate private per-restore scratch index and attributes snapshot paths with paired host-aware cleanup. */
export function createRestoreScratchPaths(
  baseDir: string,
  token: string,
  wslDistro: string | undefined
): {
  tempIndex: string
  liveAttrsIndex: string
  liveCoreAttrsPath: string
  checkpointCoreAttrsPath: string
  cleanup: () => Promise<void>
} {
  const makePath = (name: string) =>
    wslDistro ? `/tmp/${name}-${token}` : path.join(baseDir, `${name}-${token}`)
  const tempIndex = makePath('orca-restore-index')
  const liveAttrsIndex = makePath('orca-restore-attrs')
  const liveCoreAttrsPath = makePath('orca-restore-core-attrs')
  const checkpointCoreAttrsPath = makePath('orca-restore-ckpt-core-attrs')
  const cleanup = async () => {
    const host = (filePath: string) => toHostFsPath(filePath, wslDistro)
    const files = [
      ...[tempIndex, liveAttrsIndex].flatMap((p) => [host(p), `${host(p)}.lock`]),
      host(liveCoreAttrsPath),
      host(checkpointCoreAttrsPath)
    ]
    await Promise.all(files.map((file) => rm(file, { force: true }).catch(() => {})))
  }
  return { tempIndex, liveAttrsIndex, liveCoreAttrsPath, checkpointCoreAttrsPath, cleanup }
}
