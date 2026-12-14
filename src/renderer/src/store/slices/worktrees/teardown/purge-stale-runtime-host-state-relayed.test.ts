// Removing a paired machine removes the WSL host it relays (relayed-wsl:<machine>:<host>), which
// reaches this window only through it. The purge matched owners by the removed id alone, so the
// relayed host's rows counted as surviving owners, its browser pages stayed, and a folder session
// could be handed to it.
import { describe, expect, it } from 'vitest'
import type {
  BrowserPage,
  BrowserWorkspace
} from '../../../../../../shared/browser/workspaces/browser-workspace-types'
import {
  toRuntimeExecutionHostId,
  type ExecutionHostId
} from '../../../../../../shared/execution-host/execution-host'
import type { Tab } from '../../../../../../shared/workspace-layout/tab-groups/tab-types'
import type { Worktree } from '../../../../../../shared/worktree/types'
import { folderWorkspaceKey } from '../../../../../../shared/workspace/identity/workspace-scope'
import { createTestStore, seedStore } from '../../../testing/app-store-test-fixture'
import { makeTab } from '../../../terminals/testing/terminal-tab.test-fixture'

const MACHINE = 'desk-pc'
const RELAYED = 'relayed-wsl:desk-pc:wsl%3AUbuntu'
const RELAYED_HOST = toRuntimeExecutionHostId(RELAYED)
const NOW = 1_700_000_000_000

function worktree(id: string, repoId: string, extra: Partial<Worktree> = {}): Worktree {
  return {
    id,
    repoId,
    path: id.split('::')[1] ?? `/work/${id}`,
    head: 'abc123',
    branch: 'refs/heads/main',
    isBare: false,
    isMainWorktree: false,
    displayName: id,
    comment: '',
    linkedIssue: null,
    linkedLinearIssue: null,
    linkedPR: null,
    isArchived: false,
    isUnread: false,
    isPinned: false,
    sortOrder: 0,
    lastActivityAt: NOW,
    ...extra
  }
}

function unifiedTab(id: string, worktreeId: string, hostId: ExecutionHostId): Tab {
  return {
    id,
    entityId: id,
    groupId: 'g',
    worktreeId,
    executionHostId: hostId,
    contentType: 'agent-session',
    label: id,
    customLabel: null,
    color: null,
    sortOrder: 0,
    createdAt: NOW
  }
}

function browser(
  workspaceId: string,
  worktreeId: string,
  owner: string
): { workspace: BrowserWorkspace; page: BrowserPage } {
  const base = {
    url: 'https://example.com/',
    title: workspaceId,
    loading: false,
    faviconUrl: null,
    canGoBack: false,
    canGoForward: false,
    loadError: null,
    createdAt: NOW
  }
  const pageId = `${workspaceId}-page`
  return {
    page: { id: pageId, workspaceId, worktreeId, ...base, browserRuntimeEnvironmentId: owner },
    workspace: { id: workspaceId, worktreeId, activePageId: pageId, pageIds: [pageId], ...base }
  }
}

describe("purgeStaleRuntimeHostState and a removed machine's relayed WSL host", () => {
  it('counts no surviving owner in its worktree rows, so an orphan tab of that repo goes', () => {
    const orphan = 'repo-r::/work/orphan'
    const runScenario = (owner: string) => {
      const store = createTestStore()
      seedStore(store, {
        worktreesByRepo: {
          'repo-r': [worktree('repo-r::/work/a', 'repo-r', { runtimeOwnerEnvironmentId: owner })]
        },
        tabsByWorktree: { [orphan]: [makeTab({ id: 'local-orphan', worktreeId: orphan })] }
      })
      store.getState().purgeStaleRuntimeHostState([MACHINE])
      return store.getState().tabsByWorktree[orphan]
    }
    // The same as when the row names the machine itself.
    expect(runScenario(MACHINE)).toBeUndefined()
    expect(runScenario(RELAYED)).toBeUndefined()
  })

  it('purges a shared SSH worktree as its own host, keeping the SSH tabs another server serves', () => {
    const sshHost: ExecutionHostId = 'ssh:box-1'
    const sshWt = 'repo-ssh::/srv/app'
    const survivor = 'env-host-b'
    const store = createTestStore()
    seedStore(store, {
      worktreesByRepo: {
        'repo-ssh': [
          worktree(sshWt, 'repo-ssh', { hostId: sshHost, runtimeOwnerEnvironmentId: RELAYED }),
          worktree(sshWt, 'repo-ssh', { hostId: sshHost, runtimeOwnerEnvironmentId: survivor })
        ]
      },
      unifiedTabsByWorktree: {
        [sshWt]: [
          unifiedTab('chat-ssh-shared', sshWt, sshHost),
          unifiedTab('chat-relayed', sshWt, RELAYED_HOST),
          unifiedTab('chat-survivor', sshWt, toRuntimeExecutionHostId(survivor))
        ]
      },
      groupsByWorktree: {
        [sshWt]: [
          {
            id: 'g',
            worktreeId: sshWt,
            activeTabId: 'chat-ssh-shared',
            tabOrder: ['chat-ssh-shared', 'chat-relayed', 'chat-survivor']
          }
        ]
      },
      layoutByWorktree: { [sshWt]: { type: 'leaf', groupId: 'g' } },
      activeGroupIdByWorktree: { [sshWt]: 'g' }
    })
    store.getState().purgeStaleRuntimeHostState([MACHINE])
    expect(store.getState().unifiedTabsByWorktree[sshWt]?.map((t) => t.id)).toEqual([
      'chat-ssh-shared',
      'chat-survivor'
    ])
  })

  it('purges the browser pages it owns', () => {
    const wt = 'repo-r::/work/a'
    const tab = browser('bws-relayed', wt, RELAYED)
    const store = createTestStore()
    seedStore(store, {
      browserTabsByWorktree: { [wt]: [tab.workspace] },
      browserPagesByWorkspace: { 'bws-relayed': [tab.page] }
    })
    store.getState().purgeStaleRuntimeHostState([MACHINE])
    expect(store.getState().browserPagesByWorkspace['bws-relayed']).toBeUndefined()
  })

  it('is no survivor to hand a folder session to', () => {
    const folderKey = folderWorkspaceKey('aaaa1111-bbbb-4ccc-8ddd-eeee22223333')
    const store = createTestStore()
    seedStore(store, {
      // The machine owned the session; its folder row has not arrived.
      restoredRuntimeHostIdByWorkspaceSessionKey: {
        [folderKey]: toRuntimeExecutionHostId(MACHINE)
      },
      unifiedTabsByWorktree: { [folderKey]: [unifiedTab('chat-relayed', folderKey, RELAYED_HOST)] }
    })
    store.getState().purgeStaleRuntimeHostState([MACHINE])
    expect(store.getState().restoredRuntimeHostIdByWorkspaceSessionKey[folderKey]).toBeUndefined()
  })
})
