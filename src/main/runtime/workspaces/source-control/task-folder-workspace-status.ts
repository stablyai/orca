import fs from 'node:fs/promises'
import path from 'node:path'
import type { MultiRepoWorkspaceStatusSnapshot } from '../../../../shared/project/source-control/multi-repo-source-control-types'
import type { TaskFolderMemberCheckout } from '../../../../shared/project/task-folder/task-folder-types'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../shared/execution-host/execution-host'
import { readWorktreeMetaForHost } from '../../../persistence/host-qualified-worktree-meta'
import type { RuntimeStore } from '../../construction/runtime-store-contract'
import { isCanonicalPathContained } from '../task-folder/task-folder-symlink'
import {
  assertWslUncPathRunning,
  runAsWslUserAct,
  wslBlockedDistroError,
  wslDistrosForPath
} from '../../../wsl/filesystem/wsl-unc-access-gate'
import { refreshWslMappedDriveForUserAct } from '../../../wsl/filesystem/wsl-mapped-drive-share'
import { blockedWslDistroForPath } from '../../../wsl/filesystem/wsl-path-blocked-distro'
import { releaseWslDistroWorkAfterAct } from '../../../wsl/discovery/wsl-distro-act-release'
import { wslBridgeOfflineSubjectOfPath } from '../../../wsl/host-lifecycle/wsl-bridge-offline'
import { getRepoIdFromWorktreeId } from '#shared/worktree/id'
import { isDeletedFromExistingFolder } from '../../../filesystem/known-sibling-mount-proof'
import { collectMultiRepoWorkspaceStatus } from './multi-repo-status-aggregator'

export type MultiRepoStatusRequest = {
  worktreeId?: string
  memberRootPath?: string
  workspaceRoot: string
  explicitMembers?: TaskFolderMemberCheckout[]
  discoverNested?: boolean
  maxDepth?: number
  ignoreRelativePaths?: string[]
  /** The user's Refresh: it may start the stopped WSL distros the root and members live in. */
  wakeWslDistro?: boolean
}

type AuthorizeOptions = { allowMissing?: boolean; allowSymlinkLeaf?: boolean }

function statusMembers(
  members: TaskFolderMemberCheckout[] | undefined,
  memberRootPath: string | undefined
) {
  if (memberRootPath === undefined) {
    return members
  }
  const selected = members?.find(
    (member) => member.kind === 'git' && member.checkoutPath === memberRootPath
  )
  if (!selected) {
    throw new Error('Member repository not found in this workspace')
  }
  return [selected]
}

/** Members with neither a checkout nor a source repository. The primary repository never counts:
 *  removing the workspace runs Git in it. */
async function findDeletedMemberIds(
  members: readonly TaskFolderMemberCheckout[],
  taskFolderRoot: string,
  primaryRepoId: string
): Promise<string[]> {
  const root = path.resolve(taskFolderRoot)
  const deleted = await Promise.all(
    members.map(
      async (member) =>
        member.kind === 'git' &&
        member.repoId !== primaryRepoId &&
        isCanonicalPathContained(path.resolve(member.checkoutPath), root) &&
        (await isDeletedFromExistingFolder(member.checkoutPath)) &&
        (await isDeletedFromExistingFolder(member.sourcePath))
    )
  )
  return members.filter((_, index) => deleted[index]).map((member) => member.memberId)
}

/** Status of a Task Folder or plain folder, read only inside this host's authorized roots. */
export async function collectAuthorizedMultiRepoStatus(
  store: RuntimeStore,
  args: MultiRepoStatusRequest
): Promise<MultiRepoWorkspaceStatusSnapshot> {
  if (args.memberRootPath !== undefined && (!args.worktreeId || !args.memberRootPath)) {
    throw new Error('Missing task folder or member repository path')
  }
  if (args.wakeWslDistro !== true) {
    return collectStatus(store, args)
  }
  const meta = args.worktreeId
    ? readWorktreeMetaForHost(store, args.worktreeId, LOCAL_EXECUTION_HOST_ID)
    : undefined
  const root = meta ? meta.taskFolderRoot : args.workspaceRoot
  const members =
    statusMembers(meta?.taskFolderMembers, args.memberRootPath) ??
    (meta ? [] : (args.explicitMembers ?? []))
  // An offline bridge project is never started, and its distro must not be either.
  const paths = [root, ...members.map((member) => member.checkoutPath)].filter(
    (entry): entry is string => !!entry && !wslBridgeOfflineSubjectOfPath(entry)
  )
  await Promise.all(paths.map((entry) => refreshWslMappedDriveForUserAct(entry)))
  const actStartedAt = performance.now()
  const snapshot = await runAsWslUserAct(
    paths.flatMap((entry) => wslDistrosForPath(entry)),
    () => collectStatus(store, args)
  )
  // The act's settle already ends the stopped holds; work deferred until these distros run is not drained by it.
  const readDistros = [
    root,
    ...snapshot.repositories.filter((r) => !r.error).map((r) => r.rootPath)
  ].flatMap((readPath) => (readPath ? wslDistrosForPath(readPath) : []))
  for (const distro of new Set(readDistros)) {
    releaseWslDistroWorkAfterAct(distro, actStartedAt)
  }
  return snapshot
}

async function collectStatus(
  store: RuntimeStore,
  args: MultiRepoStatusRequest
): Promise<MultiRepoWorkspaceStatusSnapshot> {
  const { getAllowedRoots } = await import('../../../filesystem/access/filesystem-allowed-roots')
  const allowedRoots = await getAllowedRoots(store)
  const canonicalRoots = (
    await Promise.all(
      allowedRoots.map(async (root) =>
        // A root in a stopped WSL distro stays as written: resolving it over 9P would start it.
        (await blockedWslDistroForPath(root)) ? root : fs.realpath(root).catch(() => null)
      )
    )
  ).filter((root): root is string => root !== null)

  const authorizeAsync = async (
    candidate: string,
    options?: AuthorizeOptions
  ): Promise<string | null> => {
    // A status poll is no user act: a workspace root in a stopped WSL distro is refused untouched.
    await assertWslUncPathRunning(candidate)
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
    const allowed = canonicalRoots.some((root) => isCanonicalPathContained(real, root))
    if (!allowed) {
      throw new Error('Access denied: path is outside authorized workspace roots')
    }
    return real
  }

  // Members in a blocked WSL distro, by memberId; the collector reports these without touching them.
  const refusedMembers = new Map<string, Error>()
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
          const blocked = await blockedWslDistroForPath(member.checkoutPath)
          if (blocked) {
            // Kept from its path alone; blocked only on Windows, so its path is a Windows one.
            const target = path.win32.resolve(member.checkoutPath)
            if (!canonicalRoots.some((root) => isCanonicalPathContained(target, root))) {
              return null
            }
            refusedMembers.set(member.memberId, wslBlockedDistroError(blocked))
            return member
          }
          const authorized = await authorizeAsync(member.checkoutPath, { allowMissing: true })
          // Preserve the caller's checkoutPath spelling so symlinked ancestors (e.g. /var -> /private/var)
          // still match WorktreeMeta.taskFolderMembers and anchorCheckoutPath in Source Control actions.
          return authorized ? member : null
        })
    )
    return results.filter((entry): entry is TaskFolderMemberCheckout => entry !== null)
  }

  const discoveryOptions = {
    authorizedRoots: canonicalRoots,
    ...(args.maxDepth !== undefined ? { maxDepth: args.maxDepth } : {}),
    ...(args.ignoreRelativePaths ? { ignoreRelativePaths: args.ignoreRelativePaths } : {})
  }

  if (args.worktreeId) {
    const meta = readWorktreeMetaForHost(store, args.worktreeId, LOCAL_EXECUTION_HOST_ID)
    if (!meta?.taskFolderRoot) {
      throw new Error('Workspace metadata not found on local host')
    }
    await authorizeAsync(meta.taskFolderRoot)
    const members = statusMembers(meta.taskFolderMembers, args.memberRootPath) ?? []
    const authorizedMembers = (await authorizeMembers(members)) ?? []
    const deletedMemberIds = await findDeletedMemberIds(
      members.filter((member) => !authorizedMembers.includes(member)),
      meta.taskFolderRoot,
      getRepoIdFromWorktreeId(args.worktreeId)
    )
    const snapshot = await collectMultiRepoWorkspaceStatus({
      workspaceRoot: meta.taskFolderRoot,
      explicitMembers: authorizedMembers,
      discoverNested: args.memberRootPath === undefined && args.discoverNested,
      discoveryOptions,
      refusedMembers
    })
    return deletedMemberIds.length > 0 ? { ...snapshot, deletedMemberIds } : snapshot
  }
  // Plain folder workspaces may be registered via a symlink path; authorize its canonical target.
  await authorizeAsync(args.workspaceRoot, { allowSymlinkLeaf: true })
  const authorizedMembers = await authorizeMembers(args.explicitMembers)
  return collectMultiRepoWorkspaceStatus({
    workspaceRoot: path.resolve(args.workspaceRoot),
    explicitMembers: authorizedMembers,
    discoverNested: args.discoverNested,
    discoveryOptions,
    refusedMembers
  })
}
