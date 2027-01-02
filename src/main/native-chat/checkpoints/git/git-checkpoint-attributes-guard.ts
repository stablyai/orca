import { lstat, readlink, realpath } from 'node:fs/promises'
import path from 'node:path'
import { parseWslUncPath, toWindowsWslUncPath } from '#shared/file-access/wsl-paths'
import type { CheckpointGitTarget } from './git-checkpoint-env'
import { isCaseVariantGitAttributesPath, isGitAttributesPath } from './git-checkpoint-lfs-filters'
import {
  isHostPathContainedIn,
  isSafeWslHostPosixPath,
  resolveContainedHostTarget,
  toHostFsPath
} from './git-checkpoint-path-containment'
import { resolveCheckpointGitCommonDir } from './git-checkpoint-repo-probe'
import { isDefinitiveAbsence } from '#shared/errors/definitive-filesystem-absence'

export const MAX_SYMLINK_EXPANSIONS = 40
const PATH_SEP_RE = process.platform === 'win32' ? /[\\/]+/ : /\/+/

export type WorktreeRootBounds = {
  realTopLevel: string
  realCommonDir: string | null
}

type SymlinkChainInfo = {
  finalPath: string
  exists: boolean
  symlinkHops: string[]
  expansions: number
  entrySegments: string[] | null
  stoppedAtEntryRoot: boolean
}

type InspectSymlinkChainOptions = {
  entryRoot?: WorktreeRootBounds
  stopAtEntryRoot?: boolean
  maxExpansions?: number
}

export function canonicalGitAttributesIndexPath(relPath: string): string {
  return relPath.replace(/(^|\/)\.gitattributes$/i, '$1.gitattributes')
}

export async function statIfPresent(hostPath: string) {
  try {
    return await lstat(hostPath, { bigint: true })
  } catch (error) {
    if (isDefinitiveAbsence(error)) {
      return null
    }
    throw error
  }
}

async function isSameInode(pathA: string, pathB: string): Promise<boolean> {
  const [infoA, infoB] = await Promise.all([statIfPresent(pathA), statIfPresent(pathB)])
  return Boolean(
    infoA && infoB && infoA.ino !== 0n && infoA.dev === infoB.dev && infoA.ino === infoB.ino
  )
}

async function isAliasOfGitDir(
  entryRoot: WorktreeRootBounds,
  candidateStep: string
): Promise<boolean> {
  if (
    path.dirname(candidateStep) !== entryRoot.realTopLevel ||
    path.basename(candidateStep) === '.git'
  ) {
    return false
  }
  return isSameInode(candidateStep, path.join(entryRoot.realTopLevel, '.git'))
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
  return Boolean(
    resolved &&
    canonicalResolved &&
    (await isSameInode(resolved.hostPath, canonicalResolved.hostPath))
  )
}

export const isRoundTripSafeWslPosixPath = (linuxPath: string, wslDistro: string): boolean =>
  isSafeWslHostPosixPath(linuxPath) &&
  parseWslUncPath(toWindowsWslUncPath(linuxPath, wslDistro))?.linuxPath === linuxPath

export function assertSafeWslPosixPath(linuxPath: string, wslDistro: string, label: string): void {
  if (!isRoundTripSafeWslPosixPath(linuxPath, wslDistro)) {
    throw new Error(`Cannot restore checkpoint: unsafe WSL ${label} path "${linuxPath}".`)
  }
}

async function canonicalizeParent(hostPath: string): Promise<string> {
  const dir = path.dirname(hostPath)
  return realpath(dir).catch(() => dir)
}

/** The segments of `raw` past its root; a trailing separator adds `.`, so only a folder passes it. */
function splitPathSegments(raw: string, rootLength: number): string[] {
  const segments = raw.slice(rootLength).split(PATH_SEP_RE).filter(Boolean)
  const endsWithSep = raw.endsWith('/') || (process.platform === 'win32' && raw.endsWith('\\'))
  if (endsWithSep && segments.length > 0) {
    segments.push('.')
  }
  return segments
}

/** A symlink's target as host path parts; `root` is null for a relative target. */
function parseSymlinkTarget(
  rawTarget: string,
  wslDistro: string | undefined
): { root: string | null; segments: string[] } {
  if (wslDistro && process.platform === 'win32' && rawTarget.startsWith('/')) {
    assertSafeWslPosixPath(rawTarget, wslDistro, 'attributes symlink target')
    const uncTarget = toWindowsWslUncPath(rawTarget, wslDistro)
    const uncRoot = path.parse(uncTarget).root
    return { root: uncRoot, segments: splitPathSegments(uncTarget, uncRoot.length) }
  }
  const { root } = path.parse(rawTarget)
  return { root: root || null, segments: splitPathSegments(rawTarget, root.length) }
}

/** Walk path segments hop-by-hop (without lexically collapsing `symlink/..`) so every intermediate symlink hop is inspected. */
export async function inspectSymlinkChain(
  hostPath: string,
  wslDistro: string | undefined,
  options: InspectSymlinkChainOptions = {}
): Promise<SymlinkChainInfo> {
  const maxExpansions = options.maxExpansions ?? MAX_SYMLINK_EXPANSIONS
  const entryRoot = options.entryRoot
  const stopAtEntryRoot = Boolean(options.stopAtEntryRoot && entryRoot)
  const initial = path.parse(hostPath).root ? hostPath : path.resolve(hostPath)
  const initialParsed = path.parse(initial)
  let root = initialParsed.root
  let resolvedSegments: string[] = []
  let lastResolvedIsDir = true
  let pending = splitPathSegments(initial, root.length)
  const symlinkHops: string[] = []
  let expansions = 0
  let entrySegments: string[] | null = null
  const result = (
    finalPath: string,
    exists: boolean,
    stoppedAtEntryRoot = false
  ): SymlinkChainInfo => ({
    finalPath,
    exists,
    symlinkHops,
    expansions,
    entrySegments,
    stoppedAtEntryRoot
  })

  while (pending.length > 0) {
    const segment = pending.shift()!
    if (segment === '.' || segment === '..') {
      if (!lastResolvedIsDir) {
        return result(
          path.resolve(path.join(root, ...resolvedSegments), segment, ...pending),
          false
        )
      }
      if (segment === '..') {
        resolvedSegments.pop()
      }
      continue
    }
    const prefix = path.join(root, ...resolvedSegments, segment)
    if (entryRoot && entrySegments === null) {
      const candidateStep = path.join(await canonicalizeParent(prefix), segment)
      if (
        isPathInAnyMutableWorktree([entryRoot], candidateStep) &&
        !(await isAliasOfGitDir(entryRoot, candidateStep))
      ) {
        const relParts = path
          .relative(entryRoot.realTopLevel, candidateStep)
          .split(path.sep)
          .filter(Boolean)
        if (relParts.length > 0) {
          entrySegments = [...relParts, ...pending]
          if (stopAtEntryRoot) {
            return result(candidateStep, false, true)
          }
        }
      }
    }
    let info: Awaited<ReturnType<typeof lstat>>
    try {
      info = await lstat(prefix)
    } catch (error) {
      if (isDefinitiveAbsence(error)) {
        return result(path.resolve(await canonicalizeParent(prefix), segment, ...pending), false)
      }
      throw error
    }
    if (info.isSymbolicLink()) {
      expansions++
      if (expansions > maxExpansions) {
        throw new Error(`Cannot restore checkpoint: too many symbolic links resolving ${hostPath}`)
      }
      symlinkHops.push(path.join(await canonicalizeParent(prefix), segment))
      const rawTarget = await readlink(prefix)
      const linkTarget = parseSymlinkTarget(rawTarget, wslDistro)
      if (linkTarget.root !== null) {
        root = linkTarget.root
        resolvedSegments = []
        lastResolvedIsDir = true
      }
      pending = [...linkTarget.segments, ...pending]
      continue
    }
    resolvedSegments.push(segment)
    lastResolvedIsDir = info.isDirectory()
  }

  const current = path.join(root, ...resolvedSegments)
  const finalPath = await realpath(current).catch((error) => {
    if (isDefinitiveAbsence(error)) {
      return current
    }
    throw error
  })
  return result(finalPath, true)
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
    if (isDefinitiveAbsence(error)) {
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
  const policyFiles = [...new Set([infoAttrsHost, ...chain.symlinkHops, chain.finalPath])]
  return { realCommonDir, policyFiles }
}
