import fs from 'node:fs/promises'
import path from 'node:path'
import type { MultiRepoWorkspaceStatusSnapshot } from '../../../../shared/project/source-control/multi-repo-source-control-types'
import type { TaskFolderMemberCheckout } from '../../../../shared/project/task-folder/task-folder-types'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../shared/execution-host/execution-host'
import { getLocalTaskFolderRoots } from '../../../ipc/filesystem/access/local-task-folder-roots'
import { readWorktreeMetaForHost } from '../../../persistence/host-qualified-worktree-meta'
import type { RuntimeStore } from '../../construction/runtime-store-contract'
import { isCanonicalPathContained } from '../task-folder/task-folder-symlink'
import { collectMultiRepoWorkspaceStatus } from './multi-repo-status-aggregator'

export type MultiRepoStatusRequest = {
  worktreeId?: string
  workspaceRoot: string
  memberRootPaths?: string[]
  explicitMembers?: TaskFolderMemberCheckout[]
  discoverNested?: boolean
  maxDepth?: number
  ignoreRelativePaths?: string[]
}

type AuthorizeOptions = { allowMissing?: boolean; allowSymlinkLeaf?: boolean }

async function resolveAllowedRoots(store: RuntimeStore): Promise<string[]> {
  const { getAllowedRoots } =
    await import('../../../ipc/filesystem/access/filesystem-allowed-roots')
  const allowedRoots = await getAllowedRoots(store)
  return (
    await Promise.all(allowedRoots.map((root) => fs.realpath(root).catch(() => null)))
  ).filter((root): root is string => root !== null)
}

/** Status of a Task Folder or plain folder, read only inside this host's authorized roots. */
export async function collectAuthorizedMultiRepoStatus(
  store: RuntimeStore,
  args: MultiRepoStatusRequest
): Promise<MultiRepoWorkspaceStatusSnapshot> {
  let allRoots: Promise<string[]> | undefined
  const canonicalRoots = (): Promise<string[]> => (allRoots ??= resolveAllowedRoots(store))
  let registeredTaskRoot: string | null = null

  const authorizeAsync = async (
    candidate: string,
    options?: AuthorizeOptions
  ): Promise<string | null> => {
    const stat = await fs.lstat(candidate).catch(() => null)
    if (!stat) {
      if (options?.allowMissing) {
        return null
      }
      throw new Error('Access denied: path does not exist')
    }
    if (!options?.allowSymlinkLeaf && (stat.isSymbolicLink() || !stat.isDirectory())) {
      throw new Error('Access denied: path is not a real directory')
    }
    const real = await fs.realpath(candidate).catch(() => null)
    if (!real) {
      throw new Error('Access denied: path could not be resolved')
    }
    if (options?.allowSymlinkLeaf) {
      const targetStat = await fs.stat(real).catch(() => null)
      if (!targetStat || !targetStat.isDirectory()) {
        throw new Error('Access denied: path is not a directory')
      }
    }
    // A registered task containing its checkouts needs no probes of unrelated workspaces.
    if (registeredTaskRoot && isCanonicalPathContained(real, registeredTaskRoot)) {
      return real
    }
    const allowed = (await canonicalRoots()).some((root) => isCanonicalPathContained(real, root))
    if (!allowed) {
      throw new Error('Access denied: path is outside authorized workspace roots')
    }
    return real
  }

  const authorizeMembers = async (
    members: readonly TaskFolderMemberCheckout[] | undefined
  ): Promise<TaskFolderMemberCheckout[] | undefined> => {
    if (!members) {
      return undefined
    }
    const results = await Promise.all(
      members
        .filter((member) => member.kind === 'git')
        .map(async (member) => {
          const authorized = await authorizeAsync(member.checkoutPath, { allowMissing: true })
          // Preserve the caller's checkoutPath spelling so symlinked ancestors (e.g. /var -> /private/var)
          // still match WorktreeMeta.taskFolderMembers and anchorCheckoutPath in Source Control actions.
          return authorized ? member : null
        })
    )
    return results.filter((entry): entry is TaskFolderMemberCheckout => entry !== null)
  }

  const discoveryOptions = {
    authorizedRoots: args.discoverNested === false ? [] : await canonicalRoots(),
    ...(args.maxDepth !== undefined ? { maxDepth: args.maxDepth } : {}),
    ...(args.ignoreRelativePaths ? { ignoreRelativePaths: args.ignoreRelativePaths } : {})
  }

  if (args.worktreeId) {
    const meta = readWorktreeMetaForHost(store, args.worktreeId, LOCAL_EXECUTION_HOST_ID)
    if (!meta?.taskFolderRoot) {
      throw new Error('Workspace metadata not found on local host')
    }
    const root = path.resolve(meta.taskFolderRoot)
    if (args.discoverNested === false && getLocalTaskFolderRoots(store).includes(root)) {
      registeredTaskRoot = await fs.realpath(root).catch(() => null)
    }
    await authorizeAsync(meta.taskFolderRoot)
    const selected = args.memberRootPaths && new Set(args.memberRootPaths)
    const authorizedMembers = await authorizeMembers(
      selected
        ? meta.taskFolderMembers?.filter((member) => selected.has(member.checkoutPath))
        : meta.taskFolderMembers
    )
    return collectMultiRepoWorkspaceStatus({
      workspaceRoot: meta.taskFolderRoot,
      explicitMembers: authorizedMembers,
      discoverNested: args.discoverNested,
      discoveryOptions
    })
  }
  // Plain folder workspaces may be registered via a symlink path; authorize its canonical target.
  await authorizeAsync(args.workspaceRoot, { allowSymlinkLeaf: true })
  const authorizedMembers = await authorizeMembers(args.explicitMembers)
  return collectMultiRepoWorkspaceStatus({
    workspaceRoot: path.resolve(args.workspaceRoot),
    explicitMembers: authorizedMembers,
    discoverNested: args.discoverNested,
    discoveryOptions
  })
}
