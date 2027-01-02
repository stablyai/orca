import {
  isRemoteExecutionHostId,
  LOCAL_EXECUTION_HOST_ID
} from '#shared/execution-host/execution-host'
import {
  GitTaskFolderCommitMember,
  GitTaskFolderMember,
  GitTaskFolderMemberDiff,
  GitTaskFolderPushMember,
  GitTaskFolderStatus
} from '#shared/rpc-contract/source-control/git-task-folder-params'
import type { OrcaRuntimeService } from '../../../../orca-runtime'
import { collectAuthorizedMultiRepoStatus } from '../../../../workspaces/source-control/task-folder-workspace-status'
import {
  commitCompanionMember,
  getCompanionFileDiff,
  pushCompanionMember
} from '../../../../workspaces/task-folder/project-worktree-companion-actions'
import { defineMethod } from '../../../core'

/** The Task Folder this host runs itself; members of an SSH workspace it relays are not on this disk. */
async function resolveLocalTaskFolderWorktreeId(
  runtime: OrcaRuntimeService,
  selector: string
): Promise<string> {
  // Require this host's own row: an id shared with an SSH twin must not resolve to the twin.
  const worktree = await runtime.parts.catalog.showManagedWorktree(
    selector,
    LOCAL_EXECUTION_HOST_ID
  )
  if (isRemoteExecutionHostId(worktree.hostId)) {
    throw new Error('Task Folder Source Control is not available for this workspace host')
  }
  return worktree.id
}

export const GIT_TASK_FOLDER_METHODS = [
  defineMethod({
    name: 'git.taskFolderStatus',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'execution-host', teammate: { class: 'scoped', hostWindow: 'none' } },
    params: GitTaskFolderStatus,
    handler: async (params, { runtime }) => {
      const worktreeId = await resolveLocalTaskFolderWorktreeId(runtime, params.worktree)
      // Members come from this host's own metadata, so a client cannot widen what is read.
      return collectAuthorizedMultiRepoStatus(runtime.parts.host.requireStore(), {
        worktreeId,
        memberRootPath: params.memberRootPath,
        includeStatusTokens: params.includeStatusTokens,
        workspaceRoot: '',
        discoverNested: false,
        wakeWslDistro: params.wakeWslDistro
      })
    }
  }),
  defineMethod({
    name: 'git.taskFolderCommitMember',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: { class: 'scoped', hostWindow: 'none' } },
    params: GitTaskFolderCommitMember,
    handler: async (params, { runtime }) =>
      commitCompanionMember({
        store: runtime.parts.host.requireStore(),
        worktreeId: await resolveLocalTaskFolderWorktreeId(runtime, params.worktree),
        memberRootPath: params.memberRootPath,
        message: params.message,
        expectedStatus: params.expectedStatus,
        selectedPaths: params.selectedPaths,
        ...(params.stageAllIfIndexEmpty === undefined
          ? {}
          : { stageAllIfIndexEmpty: params.stageAllIfIndexEmpty })
      })
  }),
  defineMethod({
    name: 'git.taskFolderPushMember',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: { class: 'scoped', hostWindow: 'none' } },
    params: GitTaskFolderMember,
    handler: async (params, { runtime }) =>
      pushCompanionMember({
        store: runtime.parts.host.requireStore(),
        worktreeId: await resolveLocalTaskFolderWorktreeId(runtime, params.worktree),
        memberRootPath: params.memberRootPath,
        expectedStatus: params.expectedStatus
      })
  }),
  defineMethod({
    name: 'git.taskFolderPushReviewedMember',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: { class: 'scoped', hostWindow: 'none' } },
    params: GitTaskFolderPushMember,
    handler: async (params, { runtime }) =>
      pushCompanionMember({
        store: runtime.parts.host.requireStore(),
        worktreeId: await resolveLocalTaskFolderWorktreeId(runtime, params.worktree),
        memberRootPath: params.memberRootPath,
        expectedStatus: params.expectedStatus,
        pushTarget: params.pushTarget,
        forceWithLease: params.forceWithLease,
        setUpstream: params.setUpstream
      })
  }),
  defineMethod({
    name: 'git.taskFolderMemberDiff',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'execution-host', teammate: { class: 'scoped', hostWindow: 'none' } },
    params: GitTaskFolderMemberDiff,
    handler: async (params, { runtime }) =>
      getCompanionFileDiff({
        store: runtime.parts.host.requireStore(),
        worktreeId: await resolveLocalTaskFolderWorktreeId(runtime, params.worktree),
        memberRootPath: params.memberRootPath,
        filePath: params.filePath,
        oldPath: params.oldPath,
        ...(params.untracked === undefined ? {} : { untracked: params.untracked }),
        wakeWslDistro: params.wakeWslDistro
      })
  })
]
