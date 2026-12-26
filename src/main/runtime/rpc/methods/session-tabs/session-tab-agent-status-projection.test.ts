import { expect, it } from 'vitest'
import type { RuntimeMobileSessionTerminalClientTab } from '../../../../../shared/remote-runtime/session-graph/runtime-mobile-session-tab-contracts'
import type { RuntimeMobileSessionTabsResult } from '../../../../../shared/remote-runtime/session-graph/runtime-session-contracts'
import { projectSessionTabsForClient } from './session-tabs-client-projection'

function terminal(parentTabId: string, leafId: string): RuntimeMobileSessionTerminalClientTab {
  return {
    type: 'terminal',
    id: `${parentTabId}::${leafId}`,
    title: 'Terminal',
    parentTabId,
    leafId,
    status: 'pending-handle',
    terminal: null,
    isActive: false
  }
}

it('keeps the active group on its most recently used visible tab when hiding its chat', () => {
  const splitLayout: RuntimeMobileSessionTerminalClientTab['parentLayout'] = {
    root: {
      type: 'split',
      direction: 'vertical',
      first: { type: 'leaf', leafId: 'first' },
      second: { type: 'leaf', leafId: 'focused' }
    },
    activeLeafId: 'focused',
    expandedLeafId: null
  }
  const snapshot: RuntimeMobileSessionTabsResult = {
    worktree: 'wt',
    publicationEpoch: 'epoch',
    snapshotVersion: 1,
    activeGroupId: 'right',
    activeTabId: 'agent-session:chat',
    activeTabType: 'agent-session',
    tabGroups: [
      { id: 'left', activeTabId: 'notes', tabOrder: ['notes'] },
      {
        id: 'right',
        activeTabId: 'agent-session:chat',
        tabOrder: ['old', 'recent', 'client-page', 'agent-session:chat'],
        recentTabIds: ['old', 'recent', 'client-page', 'agent-session:chat']
      }
    ],
    tabs: [
      {
        type: 'file',
        id: 'notes',
        title: 'notes.txt',
        filePath: '/workspace/notes.txt',
        relativePath: 'notes.txt',
        language: 'plaintext',
        isDirty: false,
        isActive: false
      },
      terminal('old', 'single'),
      { ...terminal('recent', 'first'), parentLayout: splitLayout },
      { ...terminal('recent', 'focused'), parentLayout: splitLayout },
      {
        type: 'browser',
        id: 'client-page',
        title: 'Client page',
        browserWorkspaceId: 'client-page',
        browserPageId: 'page',
        placement: {
          kind: 'client',
          browserHostClientId: 'other',
          browserHostGeneration: 1,
          pageHostGeneration: 1
        },
        url: 'https://example.test/',
        loading: false,
        canGoBack: false,
        canGoForward: false,
        isActive: false
      },
      {
        type: 'agent-session',
        id: 'agent-session:chat',
        title: 'Codex',
        sessionId: 'chat',
        agent: 'codex',
        isActive: true
      }
    ]
  }

  const projected = projectSessionTabsForClient(snapshot, 'runtime', [], {
    describeClientHostedBrowserPage: () => undefined
  })

  expect({
    groupSelection: projected.tabGroups?.find((group) => group.id === 'right')?.activeTabId,
    activeGroupId: projected.activeGroupId,
    activeTabId: projected.activeTabId,
    activeTabType: projected.activeTabType,
    activeRows: projected.tabs.filter((tab) => tab.isActive).map((tab) => tab.id)
  }).toEqual({
    groupSelection: 'recent',
    activeGroupId: 'right',
    activeTabId: 'recent::focused',
    activeTabType: 'terminal',
    activeRows: ['recent::focused']
  })
})
