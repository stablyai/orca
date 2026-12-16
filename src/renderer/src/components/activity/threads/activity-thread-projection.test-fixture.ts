import { useAppStore } from '@/store'
import { acceptedAgentStatuses } from '@/store/slices/agent-status/status-ownership/accepted-agent-statuses'
import { makeStructuredChatTab, makeUnifiedTab } from '@/store/slices/tabs/tab-group.test-fixture'
import { chatPaneKey } from '../../../../../shared/agent-session/view/structured-agent-session-projection'
import type { AgentStatusEntry } from '../../../../../shared/agent-status/contracts/agent-status-types'
import {
  LOCAL_EXECUTION_HOST_ID,
  toRuntimeExecutionHostId,
  toSshExecutionHostId,
  type ExecutionHostId
} from '../../../../../shared/execution-host/execution-host'
import type { FolderWorkspace } from '../../../../../shared/folder-workspaces/folder-workspace-types'
import type { Repo } from '../../../../../shared/repository/repo-types'
import { makePaneKey } from '../../../../../shared/workspace-layout/stable-pane-id'
import type { TerminalTab } from '../../../../../shared/workspace-layout/terminal-tab-types'
import type { Worktree } from '../../../../../shared/worktree/types'

export const BASE_NOW = 1_700_000_000_000
export const REMOTE_ENV_ID = 'env-remote-1'
export const REMOTE_HOST_ID = toRuntimeExecutionHostId(REMOTE_ENV_ID)
export const SSH_CONN_ID = 'ssh-conn-1'
export const SSH_HOST_ID = toSshExecutionHostId(SSH_CONN_ID)

export function paneKeyForTab(tabId: string, leafIndex = 1): string {
  return makePaneKey(tabId, `00000000-0000-4000-8000-${leafIndex.toString(16).padStart(12, '0')}`)
}

export function makeRepo(id: string, displayName: string, executionHostId?: ExecutionHostId): Repo {
  return {
    id,
    path: `/repos/${id}`,
    displayName,
    badgeColor: '#6366f1',
    addedAt: BASE_NOW - 100_000,
    ...(executionHostId ? { executionHostId } : {})
  }
}

export function makeWorktree(
  id: string,
  repoId: string,
  displayName: string,
  overrides: Partial<Worktree> = {}
): Worktree {
  return {
    id,
    repoId,
    path: `/repos/${repoId}/${displayName}`,
    head: 'abc1234',
    branch: displayName,
    isBare: false,
    isMainWorktree: false,
    displayName,
    comment: '',
    linkedIssue: null,
    linkedPR: null,
    linkedLinearIssue: null,
    isArchived: false,
    isUnread: false,
    isPinned: false,
    sortOrder: 0,
    lastActivityAt: BASE_NOW - 10_000,
    ...overrides
  }
}

export function makeTerminalTab(
  id: string,
  worktreeId: string,
  title: string,
  overrides: Partial<TerminalTab> = {}
): TerminalTab {
  return {
    id,
    ptyId: `pty-${id}`,
    worktreeId,
    title,
    customTitle: null,
    color: null,
    isPinned: false,
    sortOrder: 0,
    createdAt: BASE_NOW - 50_000,
    ...overrides
  }
}

export function makeStatusEntry(
  paneKey: string,
  overrides: Partial<AgentStatusEntry> = {}
): AgentStatusEntry {
  return {
    state: 'working',
    prompt: `prompt for ${paneKey}`,
    updatedAt: BASE_NOW - 1_000,
    stateStartedAt: BASE_NOW - 2_000,
    agentType: 'claude',
    paneKey,
    terminalTitle: 'claude',
    stateHistory: [],
    ...overrides
  }
}

export type PropertyFixtureIds = {
  wtIds: readonly [string, string, string]
  folderId: string
  folderWtId: string
  standaloneWtId: string
  paneKey0: string
  paneKey1: string
  chatTabId: string
  movableTabId: string
  ptyHostTabId: string
}

export function seedPropertyStore(): PropertyFixtureIds {
  const wtIds = ['repo-local::/wt/0', 'repo-local::/wt/1', 'repo-shared::/wt/twin'] as const
  const folderId = 'folder-1'
  const folderWtId = `folder:${folderId}`
  const standaloneWtId = 'standalone::terminal'
  const paneKey0 = paneKeyForTab('tab-0', 1)
  const paneKey0Split = paneKeyForTab('tab-0', 5)
  const paneKey1 = paneKeyForTab('tab-1', 2)
  const paneKey2 = paneKeyForTab('tab-2', 3)
  const paneKeyFolder = paneKeyForTab('tab-folder', 4)
  const paneKeyPtyHost = paneKeyForTab('tab-pty-host', 6)
  const paneKeyStandalone = paneKeyForTab('tab-standalone', 7)
  const chatKey0 = chatPaneKey('session-0')

  const folders: FolderWorkspace[] = [
    {
      id: folderId,
      projectGroupId: 'group-1',
      folderPath: '/folders/f1',
      name: 'Folder One',
      linkedTask: null,
      comment: '',
      isArchived: false,
      isUnread: false,
      isPinned: false,
      sortOrder: 0,
      createdAt: BASE_NOW - 50_000,
      updatedAt: BASE_NOW - 10_000,
      lastActivityAt: BASE_NOW - 10_000,
      executionHostId: LOCAL_EXECUTION_HOST_ID
    }
  ]

  const uTab = (id: string, entityId: string, worktreeId: string, label: string, host = true) =>
    makeUnifiedTab({
      id,
      entityId,
      worktreeId,
      groupId: `g-${id}`,
      label,
      ...(host ? { executionHostId: LOCAL_EXECUTION_HOST_ID } : {})
    })

  useAppStore.setState({
    repos: [
      makeRepo('repo-local', 'Local Repo', LOCAL_EXECUTION_HOST_ID),
      makeRepo('repo-remote', 'Remote Repo', REMOTE_HOST_ID),
      makeRepo('repo-shared', 'Shared Local', LOCAL_EXECUTION_HOST_ID),
      makeRepo('repo-shared', 'Shared Remote', REMOTE_HOST_ID),
      makeRepo('repo-shared', 'Shared SSH', SSH_HOST_ID)
    ],
    worktreesByRepo: {
      'repo-local': [
        makeWorktree(wtIds[0], 'repo-local', 'alpha', { hostId: LOCAL_EXECUTION_HOST_ID }),
        makeWorktree(wtIds[1], 'repo-local', 'beta', { hostId: LOCAL_EXECUTION_HOST_ID })
      ],
      'repo-shared': [
        makeWorktree(wtIds[2], 'repo-shared', 'twin-local', { hostId: LOCAL_EXECUTION_HOST_ID }),
        makeWorktree(wtIds[2], 'repo-shared', 'twin-remote', { hostId: REMOTE_HOST_ID }),
        makeWorktree(wtIds[2], 'repo-shared', 'twin-ssh', { hostId: SSH_HOST_ID })
      ],
      'repo-remote': []
    },
    folderWorkspaces: folders,
    tabsByWorktree: {
      [wtIds[0]]: [
        makeTerminalTab('tab-0', wtIds[0], '⠋ task 0'),
        makeTerminalTab('tab-plain', wtIds[0], 'shell')
      ],
      [wtIds[1]]: [makeTerminalTab('tab-1', wtIds[1], 'claude 1')],
      [wtIds[2]]: [
        makeTerminalTab('tab-2', wtIds[2], 'claude twin'),
        makeTerminalTab('tab-pty-host', wtIds[2], 'pty-host term', { ptyId: 'pty-local-host' })
      ],
      [folderWtId]: [makeTerminalTab('tab-folder', folderWtId, 'folder term')],
      [standaloneWtId]: [makeTerminalTab('tab-standalone', standaloneWtId, 'standalone term')]
    },
    unifiedTabsByWorktree: {
      [wtIds[0]]: [
        uTab('ut-0', 'tab-0', wtIds[0], '⠋ task 0'),
        uTab('ut-plain', 'tab-plain', wtIds[0], 'shell'),
        makeStructuredChatTab({
          id: 'chat-tab-0',
          entityId: 'session-0',
          worktreeId: wtIds[0],
          executionHostId: LOCAL_EXECUTION_HOST_ID,
          label: 'Chat 0'
        })
      ],
      [wtIds[1]]: [uTab('ut-1', 'tab-1', wtIds[1], 'claude 1')],
      [wtIds[2]]: [
        uTab('ut-2', 'tab-2', wtIds[2], 'claude twin'),
        // No executionHostId on unified tab so owner resolution derives host from tab.ptyId.
        uTab('ut-pty-host', 'tab-pty-host', wtIds[2], 'pty-host term', false)
      ],
      [folderWtId]: [uTab('ut-folder', 'tab-folder', folderWtId, 'folder term')],
      [standaloneWtId]: [
        uTab('ut-standalone', 'tab-standalone', standaloneWtId, 'standalone term', false)
      ]
    },
    ptyIdsByTabId: {
      'tab-0': ['pty-tab-0'],
      'tab-1': ['pty-tab-1'],
      'tab-2': ['pty-tab-2'],
      'tab-pty-host': ['pty-local-host'],
      'tab-folder': ['pty-tab-folder'],
      'tab-standalone': ['pty-tab-standalone']
    },
    agentStatusByPaneKey: acceptedAgentStatuses([
      [paneKey0, makeStatusEntry(paneKey0, { tabId: 'tab-0', worktreeId: wtIds[0] })],
      [
        paneKey0Split,
        makeStatusEntry(paneKey0Split, {
          tabId: 'tab-0',
          worktreeId: wtIds[0],
          stateHistory: [
            {
              state: 'done',
              prompt: 'prior split turn',
              startedAt: BASE_NOW - 15_000,
              observedAt: BASE_NOW - 15_000
            }
          ]
        })
      ],
      [
        paneKey1,
        makeStatusEntry(paneKey1, {
          tabId: 'tab-1',
          worktreeId: wtIds[1],
          state: 'done',
          stateHistory: [
            {
              state: 'done',
              prompt: 'old turn',
              startedAt: BASE_NOW - 20_000,
              observedAt: BASE_NOW - 20_000
            }
          ]
        })
      ],
      [
        paneKey2,
        makeStatusEntry(paneKey2, { tabId: 'tab-2', worktreeId: wtIds[2], state: 'waiting' })
      ],
      [
        paneKeyPtyHost,
        makeStatusEntry(paneKeyPtyHost, { tabId: 'tab-pty-host', worktreeId: wtIds[2] })
      ],
      [
        paneKeyFolder,
        makeStatusEntry(paneKeyFolder, {
          tabId: 'tab-folder',
          worktreeId: folderWtId,
          state: 'blocked'
        })
      ],
      [
        paneKeyStandalone,
        makeStatusEntry(paneKeyStandalone, {
          tabId: 'tab-standalone',
          worktreeId: standaloneWtId,
          state: 'waiting'
        })
      ],
      [chatKey0, makeStatusEntry(chatKey0, { worktreeId: wtIds[0], structuredHostOwned: true })]
    ]),
    acknowledgedAgentsByPaneKey: {},
    activityClearedAtByPaneKey: {},
    migrationUnsupportedByPtyId: {}
  })

  return {
    wtIds,
    folderId,
    folderWtId,
    standaloneWtId,
    paneKey0,
    paneKey1,
    chatTabId: 'chat-tab-0',
    movableTabId: 'tab-1',
    ptyHostTabId: 'tab-pty-host'
  }
}
