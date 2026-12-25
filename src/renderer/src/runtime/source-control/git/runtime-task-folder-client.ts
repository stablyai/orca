import type { GitPushLease, GitPushTarget } from '../../../../../shared/worktree/types'
import type { MultiRepoWorkspaceStatusSnapshot } from '../../../../../shared/project/source-control/multi-repo-source-control-types'
import type { TaskFolderMemberCheckout } from '../../../../../shared/project/task-folder/task-folder-types'
import type { RuntimeClientTarget } from '../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import {
  isLocalExecutionHost,
  parseRoutableExecutionHostId,
  type ExecutionHostId
} from '../../../../../shared/execution-host/execution-host'
import { callRuntimeRpc } from '../../rpc/calls/runtime-rpc-call'
import { toRuntimeWorktreeSelector } from '../../rpc/targets/runtime-worktree-selector'

/** A Task Folder runs on this app or a server's runtime; SSH and unresolved owners have no route. */
export function taskFolderSourceControlTarget(
  hostId: ExecutionHostId | null | undefined
): RuntimeClientTarget | null {
  if (!hostId || isLocalExecutionHost(hostId)) {
    return { kind: 'local' }
  }
  const parsed = parseRoutableExecutionHostId(hostId)
  return parsed?.kind === 'runtime'
    ? { kind: 'environment', environmentId: parsed.environmentId }
    : null
}

export type TaskFolderSourceControlRoute = {
  target: RuntimeClientTarget
  worktreeId: string
  /** The workspace's own host id, for naming it; routing reads only `target`. */
  hostId: ExecutionHostId | null
}

// An older relaying computer refuses methods it doesn't know with this `forbidden` shape.
const UNSERVED_RELAY_METHOD =
  /^Method '[^']+' is not served by this computer, so it is not relayed$/

/** Only an explicit unknown-method refusal, by the host or the computer relaying to it, proves an older Orca. */
export function isUnknownTaskFolderMethodError(error: unknown): boolean {
  if (!error || typeof error !== 'object' || !('code' in error)) {
    return false
  }
  if (error.code === 'method_not_found' || error.code === -32601) {
    return true
  }
  const message = 'message' in error && typeof error.message === 'string' ? error.message : ''
  return error.code === 'forbidden' && UNSERVED_RELAY_METHOD.test(message)
}

export function getTaskFolderStatus(
  route: TaskFolderSourceControlRoute,
  local: {
    workspaceRoot: string
    members: readonly TaskFolderMemberCheckout[]
    memberRootPath?: string
  },
  wakeWslDistro = false
): Promise<MultiRepoWorkspaceStatusSnapshot> {
  if (route.target.kind === 'local') {
    return window.api.projects.getMultiRepoStatus({
      worktreeId: route.worktreeId,
      memberRootPath: local.memberRootPath,
      workspaceRoot: local.workspaceRoot,
      explicitMembers: [...local.members],
      discoverNested: false,
      ...(wakeWslDistro ? { wakeWslDistro: true } : {})
    })
  }
  return callRuntimeRpc<MultiRepoWorkspaceStatusSnapshot>(
    route.target,
    'git.taskFolderStatus',
    {
      worktree: toRuntimeWorktreeSelector(route.worktreeId),
      memberRootPath: local.memberRootPath,
      ...(wakeWslDistro ? { wakeWslDistro: true } : {})
    },
    { timeoutMs: 30_000 }
  )
}

export function commitTaskFolderMember(
  route: TaskFolderSourceControlRoute,
  args: {
    memberRootPath: string
    message: string
    stageAllIfIndexEmpty?: boolean
    selectedPaths?: string[]
    expectedStatus: string | undefined
  }
): Promise<{ commitHash: string; committedStagedOnly: boolean; statusToken?: string }> {
  if (!args.expectedStatus) {
    return Promise.reject(new Error('Update the workspace host and refresh before committing.'))
  }
  if (route.target.kind === 'local') {
    return window.api.projects.commitCompanionMember({ worktreeId: route.worktreeId, ...args })
  }
  return callRuntimeRpc<{ commitHash: string; committedStagedOnly: boolean; statusToken?: string }>(
    route.target,
    'git.taskFolderCommitMember',
    { worktree: toRuntimeWorktreeSelector(route.worktreeId), ...args },
    { timeoutMs: 60_000 }
  )
}

export function pushTaskFolderMember(
  route: TaskFolderSourceControlRoute,
  memberRootPath: string,
  expectedStatus: string | undefined,
  options: {
    pushTarget?: GitPushTarget
    forceWithLease?: boolean | GitPushLease
    setUpstream?: boolean
  } = {}
): Promise<{ branch: string; remote: string; compareUrl: string | null }> {
  if (!expectedStatus) {
    return Promise.reject(new Error('Update the workspace host and refresh before pushing.'))
  }
  if (route.target.kind === 'local') {
    return window.api.projects.pushCompanionMember({
      worktreeId: route.worktreeId,
      memberRootPath,
      expectedStatus,
      ...options
    })
  }
  const needsOptions = options.pushTarget || options.forceWithLease || options.setUpstream
  return callRuntimeRpc<{ branch: string; remote: string; compareUrl: string | null }>(
    route.target,
    needsOptions ? 'git.taskFolderPushReviewedMember' : 'git.taskFolderPushMember',
    {
      worktree: toRuntimeWorktreeSelector(route.worktreeId),
      memberRootPath,
      expectedStatus,
      ...(needsOptions ? options : {})
    },
    // Pushes wait on the network and credential helpers.
    { timeoutMs: 120_000 }
  )
}

export function getTaskFolderMemberDiff(
  route: TaskFolderSourceControlRoute,
  args: { memberRootPath: string; filePath: string; untracked: boolean; wakeWslDistro: boolean }
): Promise<{ diff: string }> {
  if (route.target.kind === 'local') {
    return window.api.projects.getCompanionFileDiff({ worktreeId: route.worktreeId, ...args })
  }
  return callRuntimeRpc<{ diff: string }>(
    route.target,
    'git.taskFolderMemberDiff',
    { worktree: toRuntimeWorktreeSelector(route.worktreeId), ...args },
    { timeoutMs: 30_000 }
  )
}
