import { describe, expect, it } from 'vitest'
import type { RuntimeMobileSessionSnapshotTab } from '#shared/remote-runtime/session-graph/runtime-mobile-session-tab-contracts'
import type { PublishedWorkspaceLayout } from '#shared/workspace-layout/published-layout/workspace-layout-published'
import {
  pluginFrameEventPayload,
  pluginFrameWorkspaceContext,
  pluginWorkspaceTerminal,
  projectPluginWorkspaceContext
} from './plugin-workspace-projection'
import {
  pluginTabRowsFromPublishedLayout,
  pluginTabRowsFromSnapshot,
  projectPluginWorkspaceTabs,
  readPluginWorkspaceTabRows,
  type PluginTabSnapshotSource
} from './plugin-workspace-tabs'

type SnapshotTab = RuntimeMobileSessionSnapshotTab
const ORCA_CHAT_ID = '3f2b8c1e-5a47-4c0e-9d11-7a6f2b9c0d34'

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
const browser = (id: string, title = 'Docs'): SnapshotTab => ({
  type: 'browser',
  id,
  title,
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
    chat('c1', ORCA_CHAT_ID)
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
      { id: 'c1', kind: 'chat', title: 'chat c1', terminalId: null, orcaSessionId: ORCA_CHAT_ID },
      { id: 'p1:a', kind: 'terminal', title: 'p1:a', terminalId: 'h-a', orcaSessionId: null },
      { id: 'p1:b', kind: 'terminal', title: 'p1:b', terminalId: 'h-b', orcaSessionId: null },
      {
        id: expect.stringMatching(/^editor:[0-9a-f]{16}$/),
        kind: 'editor',
        title: 'a.ts',
        terminalId: null,
        orcaSessionId: null
      },
      { id: 'p2:a', kind: 'terminal', title: 'p2:a', terminalId: null, orcaSessionId: null },
      { id: 'b1', kind: 'browser', title: 'Docs', terminalId: null, orcaSessionId: null }
    ])
    expect(JSON.stringify(framed)).not.toMatch(/secret|example\.com|filePath|url/)
  })

  it('keeps URLs and file paths out of tabs, for workers and frames alike', () => {
    const windowsFile = file('C:\\Users\\me\\secret.ts')
    const posixFile = file('/Users/me/secret.ts')
    // The id a restored or moved editor tab gets (`buildOwnedEditorFileId`).
    const ownedFile = file(
      `editor:${encodeURIComponent('repo::/work/tree')}:local:${encodeURIComponent('/Users/me/secret.ts')}`
    )
    const urlBrowser = browser('b1', 'https://internal.example/secret')
    const embeddedBrowser = browser('b2', 'Report — https://example.test/report?key=synthetic')
    const phoneBrowser = browser('b3', 'tel:+15550100')
    const rows = pluginTabRowsFromSnapshot({
      tabs: [windowsFile, posixFile, ownedFile, urlBrowser, embeddedBrowser, phoneBrowser]
    })
    const context = projectPluginWorkspaceContext(
      { worktreeId: 'repo::/work/tree', branch: 'main', displayName: 'tree' },
      [],
      rows
    )
    const framed = pluginFrameWorkspaceContext(context)
    const event = pluginFrameEventPayload('workspace.changed', { context })

    const ids = context?.tabs?.map((tab) => tab.id) ?? []
    expect(ids).toHaveLength(6)
    for (const id of ids.slice(0, 3)) {
      expect(id).toMatch(/^editor:[0-9a-f]{16}$/)
    }
    expect(new Set(ids).size).toBe(6)
    expect(ids.slice(3)).toEqual(['b1', 'b2', 'b3'])
    expect(context?.tabs?.[3].title).toBe('')
    expect(context?.tabs?.[4].title).toBe('')
    expect(context?.tabs?.[5].title).toBe('')
    const again = projectPluginWorkspaceContext(
      { worktreeId: 'repo::/work/tree', branch: 'main', displayName: 'tree' },
      [],
      rows
    )
    expect(again?.tabs?.map((tab) => tab.id)).toEqual(ids)
    for (const exposed of [context, framed, event]) {
      expect(JSON.stringify(exposed)).not.toMatch(
        /secret|internal\.example|example\.test|synthetic|Report|Users|C:/
      )
    }
  })

  it('names only Orca chat ids, and reads a paired server from its recorded layout alone', () => {
    const orcaId = '3f2b8c1e-5a47-4c0e-9d11-7a6f2b9c0d34'
    const rows = pluginTabRowsFromSnapshot({ tabs: [chat('c1', orcaId), chat('c2', '--bad id')] })
    expect(projectPluginWorkspaceTabs(rows, []).map((tab) => tab.orcaSessionId)).toEqual([
      orcaId,
      null
    ])

    const inputs = {
      hostId: 'runtime:env-1',
      localSnapshot: () => ({ tabs: [term('local', 'p0', 'a')] }),
      remoteSnapshot: (env: string) => (env === 'env-1' ? snapshot : undefined)
    }
    const remote = readPluginWorkspaceTabRows('wt', inputs)
    expect(remote?.map((row) => row.id)).toEqual(['c1', 'p1:a', 'p1:b', 'f1', 'p2:a', 'b1'])
    // Pane keys of another machine never join this machine's terminals.
    expect(remote?.some((row) => row.paneKey)).toBe(false)
    expect(
      readPluginWorkspaceTabRows('wt', { ...inputs, remoteSnapshot: () => undefined })
    ).toBeUndefined()
    expect(
      readPluginWorkspaceTabRows('wt', { ...inputs, hostId: 'local' })?.map((row) => row.id)
    ).toEqual(['local'])
  })

  it('projects layout.remoteClient.v1 published layouts in strip order without leaking paths or pane keys', () => {
    const published: PublishedWorkspaceLayout = {
      worktreeId: 'wt',
      groups: [
        { id: 'g-right', tabIds: ['term-2', 'b1', 'C:\\Users\\me\\win.ts'] },
        { id: 'g-left', tabIds: ['chat-1', 'term-1', '/Users/me/secret.ts', 'sim-1'] }
      ],
      groupLayout: {
        type: 'split',
        direction: 'horizontal',
        first: { type: 'leaf', groupId: 'g-left' },
        second: { type: 'leaf', groupId: 'g-right' }
      },
      tabs: [
        {
          id: 'term-2',
          kind: 'terminal',
          entityId: 'term-2',
          executionHostId: 'local',
          createdAt: 1,
          customTitle: 'Setup',
          color: null,
          terminal: {
            root: { type: 'leaf', leafId: 'l1' },
            panes: [{ leafId: 'l1', terminalHandle: 'term_remote' }]
          }
        },
        {
          id: 'chat-1',
          kind: 'agent-session',
          entityId: ORCA_CHAT_ID,
          executionHostId: 'local',
          createdAt: 2,
          customTitle: null,
          aiVaultTitle: { agent: 'claude', sessionId: ORCA_CHAT_ID, title: 'Main Chat' },
          color: null,
          agentSessionAgent: 'claude'
        },
        {
          id: 'term-1',
          kind: 'terminal',
          entityId: 'term-1',
          executionHostId: 'local',
          createdAt: 3,
          customTitle: null,
          color: null,
          terminal: {
            root: null,
            panes: [
              { leafId: 'a', liveTitle: 'zsh' },
              { leafId: 'b', title: 'tests' }
            ]
          }
        },
        {
          id: '/Users/me/secret.ts',
          kind: 'editor',
          entityId: '/Users/me/secret.ts',
          executionHostId: 'local',
          createdAt: 4,
          customTitle: '/Users/me/secret.ts',
          color: null
        },
        {
          id: 'sim-1',
          kind: 'simulator',
          entityId: 'sim-1',
          executionHostId: 'local',
          createdAt: 5,
          customTitle: 'iPhone',
          color: null
        },
        ...(['room', 'git-graph', 'pull-request', 'check-details', 'conflict-review'] as const).map(
          (kind) => ({
            id: kind,
            kind,
            entityId: kind,
            executionHostId: 'local' as const,
            createdAt: 5,
            customTitle: null,
            color: null
          })
        ),
        {
          id: 'b1',
          kind: 'browser',
          entityId: 'b1',
          executionHostId: 'local',
          createdAt: 6,
          customTitle: null,
          color: null
        },
        {
          id: 'C:\\Users\\me\\win.ts',
          kind: 'editor',
          entityId: 'C:\\Users\\me\\win.ts',
          executionHostId: 'local',
          createdAt: 7,
          customTitle: null,
          color: null
        }
      ],
      editorFiles: [
        {
          filePath: '/Users/me/secret.ts',
          relativePath: 'src/secret.ts',
          language: 'typescript'
        },
        {
          filePath: 'C:\\Users\\me\\win.ts',
          relativePath: 'src\\win.ts',
          language: 'typescript'
        }
      ],
      browserTabs: [
        {
          id: 'b1',
          label: 'https://internal.example/private?token=1',
          pageIds: []
        }
      ]
    }

    const rows = readPluginWorkspaceTabRows('wt', {
      hostId: 'runtime:env-1',
      localSnapshot: () => ({ tabs: [term('local', 'p0', 'a')] }),
      remoteSnapshot: () => snapshot,
      remotePublishedLayout: (env) => (env === 'env-1' ? published : undefined)
    })
    expect(rows?.some((row) => row.paneKey)).toBe(false)
    expect(pluginTabRowsFromPublishedLayout(published)).toEqual(rows)

    const projected = projectPluginWorkspaceTabs(rows ?? [], [])
    expect(projected.map((tab) => [tab.kind, tab.title, tab.orcaSessionId])).toEqual([
      ['chat', 'Main Chat', ORCA_CHAT_ID],
      ['terminal', 'zsh', null],
      ['terminal', 'tests', null],
      ['editor', 'secret.ts', null],
      ['terminal', 'Setup', null],
      ['browser', '', null],
      ['editor', 'win.ts', null]
    ])
    expect(projected[3].id).toMatch(/^editor:[0-9a-f]{16}$/)
    expect(projected[6].id).toMatch(/^editor:[0-9a-f]{16}$/)
    expect(projected[4].id).toBe('term-2::l1')
    expect(JSON.stringify(projected)).not.toMatch(
      /Users\/me|Users\\me|C:|internal\.example|token=1/
    )
  })
})
