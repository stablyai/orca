import { describe, expect, it } from 'vitest'
import type { RuntimeMobileSessionSnapshotTab } from '../../../../shared/remote-runtime/session-graph/runtime-mobile-session-tab-contracts'
import type { Tab } from '../../../../shared/workspace-layout/tab-groups/tab-types'
import {
  pluginFrameWorkspaceContext,
  pluginWorkspaceTerminal,
  projectPluginWorkspaceContext
} from './plugin-workspace-projection'
import {
  pluginTabRowsFromSnapshot,
  readPluginWorkspaceTabRows,
  type PluginTabSnapshotSource
} from './plugin-workspace-tabs'

type SnapshotTab = RuntimeMobileSessionSnapshotTab

const term = (id: string, parentTabId: string, leafId: string): SnapshotTab => ({
  type: 'terminal',
  id,
  title: id,
  parentTabId,
  leafId,
  isActive: false
})
const chat = (id: string, sessionId: string): SnapshotTab => ({
  type: 'agent-session',
  id,
  title: `chat ${id}`,
  sessionId,
  agent: 'claude',
  isActive: false
})
const file = (id: string): SnapshotTab => ({
  type: 'file',
  id,
  title: 'a.ts',
  filePath: '/secret/a.ts',
  relativePath: 'a.ts',
  language: 'typescript',
  isDirty: false,
  isActive: false
})
const browser = (id: string): SnapshotTab => ({
  type: 'browser',
  id,
  title: 'Docs',
  url: 'https://example.com/private?token=1',
  browserWorkspaceId: id,
  browserPageId: null,
  loading: false,
  canGoBack: false,
  canGoForward: false,
  isActive: false
})

// Snapshot order is not strip order: the preserved chat is appended last.
const snapshot: PluginTabSnapshotSource = {
  tabs: [
    term('p1:a', 'p1', 'a'),
    term('p1:b', 'p1', 'b'),
    file('f1'),
    term('p2:a', 'p2', 'a'),
    browser('b1'),
    chat('c1', 'sess-1')
  ],
  tabGroups: [
    { id: 'g-right', activeTabId: null, tabOrder: ['p2', 'b1'] },
    { id: 'g-left', activeTabId: null, tabOrder: ['c1', 'p1', 'f1'] }
  ],
  tabGroupLayout: {
    type: 'split',
    direction: 'horizontal',
    first: { type: 'leaf', groupId: 'g-left' },
    second: { type: 'leaf', groupId: 'g-right' }
  }
}

describe('plugin workspace tabs', () => {
  it('orders tabs as the desktop strip draws them, with split panes consecutive', () => {
    expect(pluginTabRowsFromSnapshot(snapshot).map((row) => row.id)).toEqual([
      'c1',
      'p1:a',
      'p1:b',
      'f1',
      'p2:a',
      'b1'
    ])
  })

  it('matches panes to terminals and exposes no path or url, to frames too', () => {
    const terminals = [
      pluginWorkspaceTerminal({ handle: 'h-b', title: 'b', tabId: 'p1', leafId: 'b' }),
      pluginWorkspaceTerminal({ handle: 'h-a', title: 'a', tabId: 'p1', leafId: 'a' })
    ]
    const context = projectPluginWorkspaceContext(
      { worktreeId: 'repo::/work/tree', branch: 'main', displayName: 'tree' },
      terminals,
      pluginTabRowsFromSnapshot(snapshot)
    )
    const framed = pluginFrameWorkspaceContext(context)

    expect(framed?.tabs).toEqual(context?.tabs)
    expect(context?.tabs).toEqual([
      { id: 'c1', kind: 'chat', title: 'chat c1', terminalId: null, sessionId: 'sess-1' },
      { id: 'p1:a', kind: 'terminal', title: 'p1:a', terminalId: 'h-a', sessionId: null },
      { id: 'p1:b', kind: 'terminal', title: 'p1:b', terminalId: 'h-b', sessionId: null },
      { id: 'f1', kind: 'editor', title: 'a.ts', terminalId: null, sessionId: null },
      { id: 'p2:a', kind: 'terminal', title: 'p2:a', terminalId: null, sessionId: null },
      { id: 'b1', kind: 'browser', title: 'Docs', terminalId: null, sessionId: null }
    ])
    expect(JSON.stringify(framed)).not.toMatch(/secret|example\.com|filePath|url/)
  })

  it('reads a paired server workspace from its recorded layout, else its stored session', () => {
    const remoteTab = (id: string, entityId: string): Tab => ({
      id,
      entityId,
      groupId: 'g',
      worktreeId: 'wt',
      contentType: 'terminal',
      label: id,
      customLabel: null,
      color: null,
      sortOrder: 0,
      createdAt: 0
    })
    const session = {
      unifiedTabs: { wt: [remoteTab('t1', 'tab1'), remoteTab('t2', 'tab2')] },
      tabGroups: {
        wt: [
          { id: 'g2', worktreeId: 'wt', activeTabId: null, tabOrder: ['t2'] },
          { id: 'g1', worktreeId: 'wt', activeTabId: null, tabOrder: ['t1'] }
        ]
      },
      tabGroupLayouts: {
        wt: {
          type: 'split' as const,
          direction: 'horizontal' as const,
          first: { type: 'leaf' as const, groupId: 'g1' },
          second: { type: 'leaf' as const, groupId: 'g2' }
        }
      }
    }
    const inputs = {
      hostId: 'runtime:env-1',
      localSnapshot: () => undefined,
      remoteSnapshot: (env: string) => (env === 'env-1' ? snapshot : undefined),
      session: () => session
    }

    expect(readPluginWorkspaceTabRows('wt', inputs)?.map((row) => row.id)[0]).toBe('c1')
    expect(
      readPluginWorkspaceTabRows('wt', { ...inputs, remoteSnapshot: () => undefined })?.map(
        (row) => row.id
      )
    ).toEqual(['t1', 't2'])
    expect(
      readPluginWorkspaceTabRows('wt', {
        ...inputs,
        remoteSnapshot: () => undefined,
        session: () => undefined
      })
    ).toBeUndefined()
  })
})
