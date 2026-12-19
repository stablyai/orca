import {
  isRuntimePathAbsolute,
  normalizeRuntimePathForComparison,
  relativePathInsideRoot
} from '../../shared/file-access/cross-platform-path'
import {
  LOCAL_EXECUTION_HOST_ID,
  parseExecutionHostId
} from '../../shared/execution-host/execution-host'
import { resolveRealPathSync } from '../../shared/file-access/real-path-sync'
import type { HandlerContext } from '../dispatch/dispatch'
import { RuntimeClientError } from '../runtime/connection/types'
import { getCallerExecutionHostId } from '../workspace-selection/caller-host-worktree-selection'
import {
  normalizeFileOpenPath,
  realPathForComparison,
  resolveFilePath,
  toWorktreeRootPathFlavor
} from './file-open-path'

const WORKTREE_LIST_LIMIT = 10_000

type ListedWorktree = {
  id: string
  path: string
  hostId?: string
  taskFolderRoot?: string
}

type ContainingWorktree = ListedWorktree & {
  relativePath: string
  rank: string
  realRank: string
}

export type FileOpenTarget = {
  worktree: string
  relativePath: string
}

// Explicit --worktree stays put; otherwise the longest local worktree containing the absolute path wins.
export async function resolveFileOpenTarget(
  ctx: HandlerContext,
  worktree: string,
  path: string,
  explicitWorktree: boolean
): Promise<FileOpenTarget> {
  // `./` is cwd-relative on local calls; an absolute result is outside the selected worktree.
  const resolved = await resolveFilePath(ctx, worktree, path)
  if (explicitWorktree) {
    if (isRuntimePathAbsolute(resolved)) {
      throw outsideSelectedWorktree(ctx.client.isRemote)
    }
    return { worktree, relativePath: resolved }
  }
  // Absolute opens omit --worktree: deepest containing registered worktree wins even when
  // the cwd worktree also contains the path (parent + nested registrations).
  if (isRuntimePathAbsolute(path)) {
    const absolute = isRuntimePathAbsolute(resolved) ? resolved : path
    try {
      return await listContainingFileOpenTarget(ctx, absolute)
    } catch (error) {
      // folderWorkspace rows are selected via cwd catalog but omitted from worktree.list.
      // Keep the already-resolved selected workspace when the absolute path is inside it.
      if (
        !isRuntimePathAbsolute(resolved) &&
        error instanceof RuntimeClientError &&
        error.code === 'invalid_argument' &&
        error.message === 'That absolute path is outside every registered worktree.'
      ) {
        return { worktree, relativePath: resolved }
      }
      throw error
    }
  }
  if (!isRuntimePathAbsolute(resolved)) {
    return { worktree, relativePath: resolved }
  }
  return listContainingFileOpenTarget(ctx, resolved)
}

// `resolveCurrentWorktreeSelector` throws before this when the cwd is outside every workspace.
export async function resolveAbsoluteFileOpenWithoutCwdWorktree(
  ctx: HandlerContext,
  path: string
): Promise<FileOpenTarget> {
  return listContainingFileOpenTarget(ctx, path)
}

async function listContainingFileOpenTarget(
  ctx: HandlerContext,
  absolutePath: string
): Promise<FileOpenTarget> {
  const local = !ctx.client.isRemote && getCallerExecutionHostId() === LOCAL_EXECUTION_HOST_ID
  const path = normalizeFileOpenPath(absolutePath, absolutePath, local)
  const listed = await ctx.client.call<{ worktrees: ListedWorktree[]; truncated?: boolean }>(
    'worktree.list',
    { limit: WORKTREE_LIST_LIMIT }
  )
  if (listed.result.truncated === true) {
    throw new RuntimeClientError(
      'invalid_argument',
      'The worktree list was truncated, so this absolute path was not matched to another worktree.',
      {
        nextSteps: ['Pass --worktree path:<workspace> for the workspace that contains the file.']
      }
    )
  }
  return pickContainingWorktree(ctx.cwd, path, listed.result.worktrees)
}

function outsideSelectedWorktree(isRemote: boolean): RuntimeClientError {
  return new RuntimeClientError(
    'invalid_argument',
    'That absolute path is outside the selected worktree.',
    {
      nextSteps: [
        'Pass --worktree path:<workspace> for the registered workspace that contains the file (`orca worktree ps --json`).',
        // A remote call with no --worktree fails before path resolution, so that hint is local-only.
        ...(isRemote
          ? []
          : [
              'Omit --worktree to open an absolute path that is inside another local registered worktree.'
            ])
      ]
    }
  )
}

function pickContainingWorktree(
  cwd: string,
  path: string,
  worktrees: readonly ListedWorktree[]
): FileOpenTarget {
  const callerHostId = getCallerExecutionHostId()
  const realFile = callerHostId === LOCAL_EXECUTION_HOST_ID ? realPathForComparison(path) : null
  const matches: ContainingWorktree[] = []
  const local = callerHostId === LOCAL_EXECUTION_HOST_ID
  for (const candidate of worktrees) {
    if (!candidate.id || !candidate.path || !isListedOnCallerHost(candidate.hostId, callerHostId)) {
      continue
    }
    // taskFolderRoot is the multi-member envelope; path is the anchor checkout only.
    // Match only the envelope when present so relativePath stays member-qualified
    // (anchor-only matching would send `lib/x.ts` and runtime joins taskFolderRoot → wrong file).
    const storedRoots =
      candidate.taskFolderRoot && candidate.taskFolderRoot !== candidate.path
        ? [candidate.taskFolderRoot]
        : [candidate.path]
    for (const storedRoot of storedRoots) {
      const root = normalizeFileOpenPath(storedRoot, storedRoot, local)
      const direct = relativePathInsideRoot(root, toWorktreeRootPathFlavor(root, cwd, path))
      if (direct === null && !realFile) {
        continue
      }
      const realRoot = local ? resolveRealPathSync(storedRoot) : null
      const relativePath =
        direct ?? (realRoot && realFile && relativePathInsideRoot(realRoot, realFile))
      if (!relativePath) {
        continue
      }
      matches.push({
        ...candidate,
        relativePath,
        // The length of an indirect alias does not make it a more specific worktree.
        rank: direct === null ? '' : normalizeRuntimePathForComparison(root),
        realRank: normalizeRuntimePathForComparison(realRoot ?? root)
      })
    }
  }
  const bestRealLength = Math.max(-1, ...matches.map((match) => match.realRank.length))
  const specific = matches.filter((match) => match.realRank.length === bestRealLength)
  const bestRegisteredLength = Math.max(-1, ...specific.map((match) => match.rank.length))
  const winners = new Map<string, ContainingWorktree>()
  for (const match of specific) {
    if (match.rank.length === bestRegisteredLength && !winners.has(match.id)) {
      winners.set(match.id, match)
    }
  }
  const chosen = [...winners.values()]
  const winner = chosen[0]
  if (chosen.length === 1 && winner) {
    return { worktree: `id:${winner.id}`, relativePath: winner.relativePath }
  }
  if (chosen.length > 1) {
    const validSelectorForms = chosen.map((match) => `id:${match.id}`)
    throw new RuntimeClientError(
      'selector_ambiguous',
      'More than one registered worktree contains that absolute path. Pass --worktree with one selector.',
      {
        validSelectorForms,
        nextSteps: validSelectorForms.map((selector) => `Pass --worktree ${selector}`)
      }
    )
  }
  throw new RuntimeClientError(
    'invalid_argument',
    'That absolute path is outside every registered worktree.',
    {
      nextSteps: [
        'Pass --worktree path:<workspace> when the file is in a folder workspace or on another host (`orca worktree ps --json`).',
        'Registering a folder with `orca repo add --path <dir> --kind folder` does not select it. Retry with --worktree path:<dir>.'
      ]
    }
  )
}

function isListedOnCallerHost(hostId: string | undefined, callerHostId: string): boolean {
  const rowHostId = hostId ?? LOCAL_EXECUTION_HOST_ID
  if (parseExecutionHostId(callerHostId)?.kind === 'ssh') {
    return rowHostId === callerHostId
  }
  // A local absolute path is on this machine. runtime:* can reuse that path string on another filesystem.
  return parseExecutionHostId(rowHostId)?.kind === 'local'
}
