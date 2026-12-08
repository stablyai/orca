import { describe, expect, it } from 'vitest'
import {
  LOCAL_EXECUTION_HOST_ID,
  type ExecutionHostId
} from '../../../../shared/execution-host/execution-host'
import { getDefaultWorkspaceSession } from '../../../../shared/orca-profiles/constants'
import type { Repo } from '../../../../shared/repository/repo-types'
import { ORCA_LAYOUT_OWNER_IS_MAIN } from '../../../../shared/workspace-layout/layout-owner-switch'
import type { WorkspaceSessionState } from '../../../../shared/workspace-session/workspace-session-state-types'
import type { RuntimeWorktreePsSummary } from '../../../../shared/worktree/catalog/runtime-worktree-contracts'
import { applyRuntimeWorktreePsSessionActivity } from './runtime-worktree-ps-activity'
import { runtimeWorktreePsRowKey } from './runtime-worktree-summary-paths'

function makeRepo(id: string, executionHostId: ExecutionHostId): Repo {
  return {
    id,
    path: `/work/${id}`,
    displayName: id,
    badgeColor: '#60a5fa',
    addedAt: 1_700_000_000_000,
    executionHostId,
    ...(executionHostId.startsWith('ssh:') ? { connectionId: executionHostId.slice(4) } : {})
  }
}

function makeSummary(
  worktreeId: string,
  repoId: string,
  hostId: ExecutionHostId
): RuntimeWorktreePsSummary {
  return {
    worktreeId,
    repoId,
    hostId,
    repo: repoId,
    path: `/work/${repoId}/${worktreeId}`,
    branch: 'main',
    isMainWorktree: false,
    isArchived: false,
    hasHostSidebarActivity: false,
    parentWorktreeId: null,
    childWorktreeIds: [],
    displayName: worktreeId,
    workspaceStatus: '',
    sortOrder: 0,
    linkedIssue: null,
    linkedPR: null,
    linkedLinearIssue: null,
    linkedGitLabMR: null,
    linkedGitLabIssue: null,
    comment: '',
    isPinned: false,
    isActive: false,
    unread: false,
    liveTerminalCount: 0,
    hasAttachedPty: false,
    lastOutputAt: null,
    preview: '',
    status: 'inactive',
    agents: []
  }
}

describe.runIf(ORCA_LAYOUT_OWNER_IS_MAIN)(
  'applyRuntimeWorktreePsSessionActivity cross-host active workspace',
  () => {
    it('marks only the active workspace from local session across local <-> SSH host switches even when SSH partition retains stale focus', () => {
      const sshHost: ExecutionHostId = 'ssh:box-1'
      const localRepo = makeRepo('repo-local', LOCAL_EXECUTION_HOST_ID)
      const sshRepo = makeRepo('repo-ssh', sshHost)
      const sharedId = 'repo-shared::/work/wt-same'
      const localWt = 'repo-local::/work/wt-local'
      const sshWt = 'repo-ssh::/work/wt-ssh'

      const runActivity = (
        localSession: WorkspaceSessionState,
        sshSession: WorkspaceSessionState
      ): Map<string, RuntimeWorktreePsSummary> => {
        const rows = [
          makeSummary(localWt, localRepo.id, LOCAL_EXECUTION_HOST_ID),
          makeSummary(sshWt, sshRepo.id, sshHost),
          makeSummary(sharedId, localRepo.id, LOCAL_EXECUTION_HOST_ID),
          makeSummary(sharedId, sshRepo.id, sshHost)
        ]
        const summaries = new Map(rows.map((row) => [runtimeWorktreePsRowKey(row), row]))
        const sessions = new Map<ExecutionHostId, WorkspaceSessionState>([
          [LOCAL_EXECUTION_HOST_ID, localSession],
          [sshHost, sshSession]
        ])
        applyRuntimeWorktreePsSessionActivity({
          store: {
            getWorkspaceSession: (hostId?: ExecutionHostId) =>
              sessions.get(hostId ?? LOCAL_EXECUTION_HOST_ID) ?? getDefaultWorkspaceSession()
          },
          summaries,
          repoById: new Map([
            [localRepo.id, localRepo],
            [sshRepo.id, sshRepo]
          ]),
          ptysById: new Map(),
          tabs: new Map(),
          paneOf: () => ({ tabId: null, paneKey: null, recordedAtGraphSequence: 0 }),
          getTerminalHandlesForPty: () => [],
          readChatStatus: () => undefined,
          getSummary: (worktreeId, hostId) =>
            summaries.get(runtimeWorktreePsRowKey({ worktreeId, hostId })) ?? null
        })
        return summaries
      }

      // SSH partition still holds stale activeWorktreeId from a prior session/PTY seed.
      const staleSshSession: WorkspaceSessionState = {
        ...getDefaultWorkspaceSession(),
        activeWorktreeId: sshWt,
        activeWorkspaceExecutionHostId: sshHost
      }

      // 1. Focus switches to SSH workspace -> only sshWt is active.
      const whileOnSsh = runActivity(
        {
          ...getDefaultWorkspaceSession(),
          activeWorktreeId: sshWt,
          activeWorkspaceExecutionHostId: sshHost
        },
        staleSshSession
      )
      expect(
        whileOnSsh.get(runtimeWorktreePsRowKey({ worktreeId: sshWt, hostId: sshHost }))?.isActive
      ).toBe(true)
      expect(
        whileOnSsh.get(
          runtimeWorktreePsRowKey({ worktreeId: localWt, hostId: LOCAL_EXECUTION_HOST_ID })
        )?.isActive
      ).toBe(false)

      // 2. Focus switches back to local workspace -> sshWt is no longer active despite stale SSH partition focus.
      const backOnLocal = runActivity(
        {
          ...getDefaultWorkspaceSession(),
          activeWorktreeId: localWt,
          activeWorkspaceExecutionHostId: LOCAL_EXECUTION_HOST_ID
        },
        staleSshSession
      )
      expect(
        backOnLocal.get(
          runtimeWorktreePsRowKey({ worktreeId: localWt, hostId: LOCAL_EXECUTION_HOST_ID })
        )?.isActive
      ).toBe(true)
      expect(
        backOnLocal.get(runtimeWorktreePsRowKey({ worktreeId: sshWt, hostId: sshHost }))?.isActive
      ).toBe(false)

      // 3. Same worktree id on two hosts -> host stamp selects only the SSH copy.
      const onSharedSsh = runActivity(
        {
          ...getDefaultWorkspaceSession(),
          activeWorktreeId: sharedId,
          activeWorkspaceExecutionHostId: sshHost
        },
        staleSshSession
      )
      expect(
        onSharedSsh.get(runtimeWorktreePsRowKey({ worktreeId: sharedId, hostId: sshHost }))
          ?.isActive
      ).toBe(true)
      expect(
        onSharedSsh.get(
          runtimeWorktreePsRowKey({ worktreeId: sharedId, hostId: LOCAL_EXECUTION_HOST_ID })
        )?.isActive
      ).toBe(false)
    })
  }
)
