import { describe, expect, it } from 'vitest'
import { useAppStore } from '@/store/index'
import type { RuntimeStatuses } from '@/store/slices/runtime-status/views/runtime-status-owner'
import type { ExecutionHostId } from '#shared/execution-host/execution-host'
import { getDefaultSettings } from '#shared/orca-profiles/constants'
import type { RuntimeHostStatusSnapshot } from '#shared/remote-runtime/host-status/runtime-host-status'
import {
  resolveQuickCommandHostTarget,
  type QuickCommandHostTargetState
} from './quick-command-host-platform'

function makeState(overrides: {
  terminalWindowsShell?: string
  tabShellOverride?: string
  executionHostId?: ExecutionHostId
  connectionId?: string
  worktreePath?: string
}): QuickCommandHostTargetState {
  const base = useAppStore.getState()
  return {
    ...base,
    activeRepoId: 'repo-1',
    activeWorktreeId: 'wt-1',
    repos: [
      {
        id: 'repo-1',
        path: 'C:\\repo',
        displayName: 'repo',
        badgeColor: '#000000',
        addedAt: 0,
        executionHostId: overrides.executionHostId ?? 'local',
        connectionId: overrides.connectionId
      }
    ],
    worktreesByRepo: {
      'repo-1': [
        {
          id: 'wt-1',
          repoId: 'repo-1',
          path: overrides.worktreePath ?? 'C:\\repo',
          head: '',
          branch: 'main',
          isBare: false,
          isMainWorktree: true,
          displayName: 'main',
          comment: '',
          linkedIssue: null,
          linkedLinearIssue: null,
          linkedPR: null,
          isArchived: false,
          isUnread: false,
          isPinned: false,
          sortOrder: 0,
          lastActivityAt: 0
        }
      ]
    },
    folderWorkspaces: [],
    projects: [],
    projectGroups: [],
    tabsByWorktree: {
      'wt-1': overrides.tabShellOverride
        ? [{ id: 'tab-1', shellOverride: overrides.tabShellOverride }]
        : [{ id: 'tab-1' }]
    },
    settings: {
      ...getDefaultSettings('C:\\Users\\test'),
      terminalWindowsShell: overrides.terminalWindowsShell ?? 'powershell.exe'
    },
    sshConnectionStates: new Map(
      overrides.connectionId
        ? [
            [
              overrides.connectionId,
              {
                targetId: overrides.connectionId,
                status: 'connected' as const,
                remotePlatform: 'win32' as const,
                error: null,
                reconnectAttempt: 0
              }
            ]
          ]
        : []
    ),
    sshStateByEnvironment: new Map()
  }
}

describe('resolveQuickCommandHostTarget', () => {
  it('resolves local Windows PowerShell, cmd.exe, Git Bash and per-pane shell overrides', () => {
    const emptyStatuses: RuntimeStatuses = new Map()
    expect(
      resolveQuickCommandHostTarget({
        state: makeState({ terminalWindowsShell: 'powershell.exe' }),
        statuses: emptyStatuses,
        worktreeId: 'wt-1',
        clientPlatform: 'win32',
        gitBashAvailable: true
      })
    ).toEqual({ hostPlatform: 'win32', shellFamily: 'powershell' })

    expect(
      resolveQuickCommandHostTarget({
        state: makeState({ terminalWindowsShell: 'cmd.exe' }),
        statuses: emptyStatuses,
        worktreeId: 'wt-1',
        clientPlatform: 'win32',
        gitBashAvailable: true
      })
    ).toEqual({ hostPlatform: 'win32', shellFamily: 'cmd' })

    expect(
      resolveQuickCommandHostTarget({
        state: makeState({ terminalWindowsShell: 'git-bash' }),
        statuses: emptyStatuses,
        worktreeId: 'wt-1',
        clientPlatform: 'win32',
        gitBashAvailable: true
      })
    ).toEqual({ hostPlatform: 'win32', shellFamily: 'posix' })

    // Live pane cmd.exe override beats global PowerShell default.
    expect(
      resolveQuickCommandHostTarget({
        state: makeState({ terminalWindowsShell: 'powershell.exe', tabShellOverride: 'cmd.exe' }),
        statuses: emptyStatuses,
        worktreeId: 'wt-1',
        clientPlatform: 'win32',
        gitBashAvailable: true,
        tabId: 'tab-1'
      })
    ).toEqual({ hostPlatform: 'win32', shellFamily: 'cmd' })

    // Missing Git Bash falls back to PowerShell, matching PTY spawn.
    expect(
      resolveQuickCommandHostTarget({
        state: makeState({ terminalWindowsShell: 'git-bash' }),
        statuses: emptyStatuses,
        worktreeId: 'wt-1',
        clientPlatform: 'win32',
        gitBashAvailable: false
      })
    ).toEqual({ hostPlatform: 'win32', shellFamily: 'powershell' })
  })

  it('uses paired server reported Windows shell and leaves unknown SSH Windows shells undefined', () => {
    const winSnapshot: RuntimeHostStatusSnapshot = {
      environmentId: 'env-win',
      pairingRevision: 1,
      sequence: 1,
      checkedAt: 1,
      verification: 'verified',
      transport: 'ready',
      status: {
        runtimeId: 'rt-win',
        rendererGraphEpoch: 1,
        graphStatus: 'ready',
        authoritativeWindowId: 1,
        liveTabCount: 1,
        liveLeafCount: 1,
        hostPlatform: 'win32',
        terminalWindowsShell: 'cmd.exe'
      }
    }
    const statuses: RuntimeStatuses = new Map([['env-win', winSnapshot]])

    expect(
      resolveQuickCommandHostTarget({
        state: makeState({ executionHostId: 'runtime:env-win' }),
        statuses,
        worktreeId: 'wt-1',
        clientPlatform: 'darwin'
      })
    ).toEqual({ hostPlatform: 'win32', shellFamily: 'cmd' })

    expect(
      resolveQuickCommandHostTarget({
        state: makeState({ executionHostId: 'ssh:win-box', connectionId: 'win-box' }),
        statuses: new Map(),
        worktreeId: 'wt-1',
        clientPlatform: 'darwin'
      })
    ).toEqual({ hostPlatform: 'win32', shellFamily: undefined })
  })
})
