import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { BrowserWorkspace } from '../../../../shared/browser/workspaces/browser-workspace-types'
import { getDefaultPersistedState } from '../../../../shared/orca-profiles/constants'
import type { PersistedState } from '../../../../shared/orca-profiles/persisted-state-types'
import type { WorkspaceSessionState } from '../../../../shared/workspace-session/workspace-session-state-types'
import { hostWorktreeTarget } from '../../../../shared/worktree/host-qualified-identity'
import { Store } from '../../loading-store/store'

const ID = 'app::/mnt/d/trees/one'
const LEAF = '11111111-1111-4111-8111-111111111111'
const row = { groupId: 'g1', worktreeId: ID, customLabel: null, color: null, createdAt: 0 }
const file = (
  name: string
): NonNullable<WorkspaceSessionState['openFilesByWorktree']>[string][0] => ({
  filePath: `/mnt/d/trees/one/${name}`,
  relativePath: name,
  worktreeId: ID,
  language: 'plaintext'
})
const fileTab = (name: string, sortOrder: number) => ({
  ...row,
  id: file(name).filePath,
  entityId: file(name).filePath,
  contentType: 'editor' as const,
  label: name,
  sortOrder
})
const terminalTab = {
  id: 'shell',
  ptyId: null,
  worktreeId: ID,
  title: 'Terminal 1',
  customTitle: null,
  color: null,
  sortOrder: 0,
  createdAt: 0
}
const browserTab = (id: string): BrowserWorkspace => ({
  id,
  worktreeId: ID,
  activePageId: null,
  pageIds: [],
  url: 'about:blank',
  title: '',
  loading: false,
  faviconUrl: null,
  canGoBack: false,
  canGoForward: false,
  loadError: null,
  createdAt: 0
})
const stayed: WorkspaceSessionState = {
  ...getDefaultPersistedState('/home/dev').workspaceSession,
  tabsByWorktree: { [ID]: [terminalTab] },
  terminalLayoutsByTabId: {
    shell: { root: { type: 'leaf', leafId: LEAF }, activeLeafId: LEAF, expandedLeafId: null }
  },
  openFilesByWorktree: { [ID]: [file('a.txt'), file('b.txt')] },
  browserTabsByWorktree: { [ID]: [browserTab('web')] },
  browserPagesByWorkspace: { web: [] },
  unifiedTabs: {
    [ID]: [
      { ...row, id: 'shell', entityId: 'shell', contentType: 'terminal', label: 'T', sortOrder: 0 },
      fileTab('a.txt', 1),
      fileTab('b.txt', 2)
    ]
  },
  tabGroups: {
    [ID]: [
      {
        id: 'g1',
        worktreeId: ID,
        activeTabId: 'shell',
        tabOrder: ['shell', file('a.txt').filePath, file('b.txt').filePath]
      }
    ]
  },
  tabGroupLayouts: { [ID]: { type: 'leaf', groupId: 'g1' } },
  activeGroupIdByWorktree: { [ID]: 'g1' },
  activeWorktreeId: ID,
  lastVisitedAtByWorktreeId: { [ID]: 9 }
}
const request = { migrationId: 'm1', worktreeId: ID, session: stayed }

const TAKEN = { state: 'imported', notTaken: [] }

let host: Store

function open(
  session: Partial<WorkspaceSessionState> = {},
  state: Partial<PersistedState> = {}
): Store {
  const defaults = getDefaultPersistedState('/home/dev')
  return new Store({
    serializedState: JSON.stringify({
      ...defaults,
      repos: [
        { id: 'app', path: '/home/dev/app', displayName: 'app', badgeColor: '#000', addedAt: 0 }
      ],
      orcadMigrationEvictedReceipts: ['m1', 'm2'].map((migrationId) => ({
        migrationId,
        manifestSha256: 'a'.repeat(64),
        importedAt: '2026-12-01T00:00:00.000Z'
      })),
      workspaceSession: { ...defaults.workspaceSession, ...session },
      ...state
    })
  })
}
const tabIds = (): string[] =>
  (host.getWorkspaceSession().unifiedTabs?.[ID] ?? []).map(({ id }) => id)

afterEach(() => vi.useRealTimers())
beforeEach(() => {
  // What is left of a workspace whose tabs were all closed.
  host = open({
    tabGroups: { [ID]: [{ id: 'emptied', worktreeId: ID, activeTabId: null, tabOrder: [] }] },
    tabGroupLayouts: { [ID]: { type: 'leaf', groupId: 'emptied' } },
    lastVisitedAtByWorktreeId: { [ID]: 5 }
  })
})

it('takes the tabs once: closed ones never come back, unless the workspace itself was removed', () => {
  expect(host.parts.orcadStayedTabs.importStayedTabs(request)).toEqual(TAKEN)
  const taken = host.getWorkspaceSession()
  expect(tabIds()).toEqual(['shell', file('a.txt').filePath, file('b.txt').filePath])
  expect(taken.terminalLayoutsByTabId.shell?.root).toEqual({ type: 'leaf', leafId: LEAF })
  expect(taken.tabsByWorktree[ID]?.map(({ ptyId }) => ptyId)).toEqual([null])
  expect(taken.tabGroups?.[ID]?.map(({ id }) => id)).toEqual(['g1'])
  expect(taken).toMatchObject({ activeWorktreeId: null, lastVisitedAtByWorktreeId: { [ID]: 5 } })

  // The user closes them all, and the host restarts.
  host = open({}, { worktreeMeta: { ...host.getAllWorktreeMeta() } })
  expect(host.parts.orcadStayedTabs.importStayedTabs(request)).toEqual({
    state: 'already-imported',
    notTaken: []
  })
  expect(tabIds()).toEqual([])

  host.parts.metadata.removeWorktreeMeta(hostWorktreeTarget({ id: ID, hostId: 'local' }))
  expect(host.parts.orcadStayedTabs.importStayedTabs(request)).toEqual(TAKEN)
})

it('adds only missing files to a workspace with tabs of its own, after them', () => {
  host = open({
    openFilesByWorktree: { [ID]: [file('b.txt')] },
    unifiedTabs: { [ID]: [{ ...fileTab('b.txt', 4), groupId: 'own', label: 'mine' }] },
    tabGroups: {
      [ID]: [
        {
          id: 'own',
          worktreeId: ID,
          activeTabId: file('b.txt').filePath,
          tabOrder: [file('b.txt').filePath]
        }
      ]
    },
    tabGroupLayouts: { [ID]: { type: 'leaf', groupId: 'own' } }
  })
  expect(host.parts.orcadStayedTabs.importStayedTabs(request)).toEqual({
    state: 'imported',
    notTaken: [
      { kind: 'terminal', id: 'shell', reason: 'has-own-tabs' },
      { kind: 'browser', id: 'web', reason: 'has-own-tabs' },
      { kind: 'file', id: file('b.txt').filePath, reason: 'already-open' }
    ]
  })
  const session = host.getWorkspaceSession()
  expect(session.unifiedTabs?.[ID]).toMatchObject([
    { id: file('b.txt').filePath, label: 'mine' },
    { contentType: 'editor', groupId: 'own' }
  ])
  const added = tabIds()[1]
  expect(session.tabGroups?.[ID]).toMatchObject([
    {
      id: 'own',
      activeTabId: file('b.txt').filePath,
      tabOrder: [file('b.txt').filePath, added]
    }
  ])
  expect(session.openFilesByWorktree?.[ID]?.map(({ relativePath }) => relativePath)).toEqual([
    'b.txt',
    'a.txt'
  ])
  expect(session.tabsByWorktree[ID] ?? []).toEqual([])
})

it.each<[string, Partial<WorkspaceSessionState>]>([
  ['terminal', { tabsByWorktree: { [ID]: [{ ...terminalTab, id: 'own', ptyId: 'p' }] } }],
  ['browser tab', { browserTabsByWorktree: { [ID]: [browserTab('own')] } }],
  [
    'tab only the tab bar knows',
    { unifiedTabs: { [ID]: [{ ...fileTab('own', 0), contentType: 'agent-session' }] } }
  ]
])('leaves a workspace alone but for files when it holds just one %s', (_name, own) => {
  host = open(own)
  const ids = (session: WorkspaceSessionState): (string[] | undefined)[] =>
    [session.tabsByWorktree, session.browserTabsByWorktree].map((tabs) =>
      tabs?.[ID]?.map(({ id }) => id)
    )
  const before = ids(host.getWorkspaceSession())
  expect(host.parts.orcadStayedTabs.importStayedTabs(request).notTaken).toMatchObject([
    { kind: 'terminal' },
    { kind: 'browser' }
  ])
  expect(ids(host.getWorkspaceSession())).toEqual(before)
  expect(host.getWorkspaceSession().openFilesByWorktree?.[ID]).toHaveLength(2)
})

it("keeps the host's records of an emptied workspace that are no tabs", () => {
  // Old records of this kind expire.
  vi.useFakeTimers({ now: 2, toFake: ['Date'] })
  const paneKey = `gone:${LEAF}`
  const closed = { worktreeId: ID, closedAt: 1 }
  const records = {
    defaultTerminalTabsAppliedByWorktreeId: { [ID]: true as const },
    closedTerminalTabTombstonesByTabId: { gone: closed },
    closedTerminalPanesByPaneKey: {
      [paneKey]: { ...closed, ptyId: 'p', incarnationId: LEAF }
    }
  }
  host = open({ ...records, activeGroupIdByWorktree: { [ID]: 'emptied' } })
  const before = structuredClone(host.getWorkspaceSession())
  expect(before).toMatchObject(records)
  host.parts.orcadStayedTabs.importStayedTabs(request)
  expect(host.getWorkspaceSession()).toMatchObject({
    ...records,
    activeGroupIdByWorktree: { [ID]: 'g1' }
  })
})

it('leaves out unsaved text and rows it can not hold, names them, and takes the rest', () => {
  host = open({
    tabsByWorktree: { 'app::/home/dev/app': [{ ...terminalTab, id: 'taken', ptyId: 'p' }] }
  })
  const files = stayed.openFilesByWorktree![ID]!
  const session = {
    ...stayed,
    tabsByWorktree: { [ID]: [terminalTab, { ...terminalTab, id: 'taken' }, { id: 'broken' }] },
    openFilesByWorktree: {
      [ID]: [
        { ...files[0], dirtyDraftContent: 'typed' },
        files[1],
        { ...file('far.txt'), runtimeEnvironmentId: 'elsewhere' }
      ],
      'other::/mnt/d/else': [file('foreign.txt')]
    },
    browserTabsByWorktree: { [ID]: [{ ...browserTab('web'), sessionProfileId: 'work' }] },
    markdownFrontmatterVisible: { [file('far.txt').filePath]: false },
    unifiedTabs: {
      [ID]: [
        ...stayed.unifiedTabs![ID]!,
        { ...fileTab('ssh', 4), contentType: 'terminal', executionHostId: 'ssh:box' },
        { ...fileTab('chat', 5), id: 'chat', contentType: 'agent-session' }
      ]
    }
  }
  const sent = { ...request, session }
  const first = host.parts.orcadStayedTabs.importStayedTabs(sent)
  expect(first.state).toBe('imported')
  expect(
    first.notTaken?.toSorted((a, b) => a.id.localeCompare(b.id) || a.kind.localeCompare(b.kind))
  ).toEqual([
    { kind: 'text', id: file('a.txt').filePath, reason: 'unsaved-text' },
    { kind: 'file', id: file('far.txt').filePath, reason: 'invalid' },
    { kind: 'file', id: file('foreign.txt').filePath, reason: 'invalid' },
    { kind: 'terminal', id: file('ssh').filePath, reason: 'invalid' },
    { kind: 'terminal', id: 'broken', reason: 'invalid' },
    { kind: 'other', id: 'chat', reason: 'unsupported' },
    { kind: 'terminal', id: 'taken', reason: 'invalid' },
    { kind: 'browser', id: 'web', reason: 'invalid' }
  ])
  const taken = host.getWorkspaceSession()
  expect(tabIds()).toEqual(['shell', file('a.txt').filePath, file('b.txt').filePath])
  expect(taken.tabsByWorktree[ID]?.map(({ id }) => id)).toEqual(['shell'])
  expect(taken.tabsByWorktree['app::/home/dev/app']?.map(({ id }) => id)).toEqual(['taken'])
  expect(taken.browserTabsByWorktree?.[ID]).toEqual([])
  expect(JSON.stringify(taken)).not.toMatch(/typed|far\.txt|foreign/)

  // After a lost answer the desktop still learns what stayed with it.
  host = open({}, { worktreeMeta: { ...host.getAllWorktreeMeta() } })
  expect(host.parts.orcadStayedTabs.importStayedTabs(sent)).toEqual({
    state: 'already-imported',
    notTaken: first.notTaken
  })
})

it('takes every tab when the host uses the id of their group in another workspace', () => {
  const other = 'app::/home/dev/app'
  host = open({
    tabGroups: { [other]: [{ id: 'g1', worktreeId: other, activeTabId: null, tabOrder: [] }] }
  })
  expect(host.parts.orcadStayedTabs.importStayedTabs(request)).toEqual(TAKEN)
  const { unifiedTabs, tabGroups, tabGroupLayouts, activeGroupIdByWorktree } =
    host.getWorkspaceSession()
  const groupId = tabGroups?.[ID]?.[0]?.id
  expect(groupId).toEqual(expect.not.stringMatching(/^g1$/))
  expect(tabGroups?.[ID]).toHaveLength(1)
  expect(tabGroups?.[ID]?.[0]?.tabOrder).toEqual(tabIds())
  expect(tabGroups?.[other]?.map(({ id }) => id)).toEqual(['g1'])
  expect(unifiedTabs?.[ID]?.map((tab) => tab.groupId)).toEqual([groupId, groupId, groupId])
  expect(tabGroupLayouts?.[ID]).toEqual({ type: 'leaf', groupId })
  expect(activeGroupIdByWorktree?.[ID]).toBe(groupId)
})

it('takes a tab group that was saved twice as one', () => {
  const [group] = stayed.tabGroups![ID]!
  const [shell, ...files] = group!.tabOrder
  const tabGroups = {
    [ID]: [
      { ...group!, tabOrder: [shell!] },
      { ...group!, tabOrder: files }
    ]
  }
  const session = { ...stayed, tabGroups }
  expect(host.parts.orcadStayedTabs.importStayedTabs({ ...request, session })).toEqual(TAKEN)
  expect(host.getWorkspaceSession().tabGroups?.[ID]).toMatchObject([
    { id: 'g1', tabOrder: group!.tabOrder }
  ])
})

it.each([
  ['with its own row', {}],
  ['that only the tab bar has', { tabsByWorktree: {} }]
])('leaves out a terminal %s whose id has another record on the host', (_name, sent) => {
  const layout = stayed.terminalLayoutsByTabId.shell!
  const onHost = { ...layout, titlesByLeafId: { [LEAF]: 'host' } }
  host = open({ terminalLayoutsByTabId: { shell: onHost } })
  const session = { ...stayed, ...sent }
  expect(host.parts.orcadStayedTabs.importStayedTabs({ ...request, session })).toEqual({
    state: 'imported',
    notTaken: [{ kind: 'terminal', id: 'shell', reason: 'invalid' }]
  })
  expect(tabIds()).toEqual([file('a.txt').filePath, file('b.txt').filePath])
  expect(host.getWorkspaceSession().terminalLayoutsByTabId.shell).toMatchObject(onHost)
})

it("takes the rest when another workspace's tab bar has the id of a terminal only this bar has", () => {
  const other = 'app::/home/dev/app'
  const [shell] = stayed.unifiedTabs![ID]!
  const onHost = { ...shell!, worktreeId: other, groupId: 'theirs' }
  host = open({
    unifiedTabs: { [other]: [onHost] },
    tabGroups: {
      [other]: [{ id: 'theirs', worktreeId: other, activeTabId: 'shell', tabOrder: ['shell'] }]
    }
  })
  const session = { ...stayed, tabsByWorktree: {} }
  expect(host.parts.orcadStayedTabs.importStayedTabs({ ...request, session })).toEqual({
    state: 'imported',
    notTaken: [{ kind: 'terminal', id: 'shell', reason: 'invalid' }]
  })
  expect(tabIds()).toEqual([file('a.txt').filePath, file('b.txt').filePath])
  // With the id free, the terminal comes with its panes.
  host = open()
  expect(host.parts.orcadStayedTabs.importStayedTabs({ ...request, session })).toEqual(TAKEN)
  expect(host.getWorkspaceSession().terminalLayoutsByTabId.shell?.activeLeafId).toBe(LEAF)
})

it('leaves out a browser tab whose id has other pages on the host', () => {
  const { activePageId: _active, pageIds: _pages, ...shown } = browserTab('page')
  const page = { ...shown, workspaceId: 'web' }
  host = open({ browserPagesByWorkspace: { web: [page] } })
  expect(host.parts.orcadStayedTabs.importStayedTabs(request)).toEqual({
    state: 'imported',
    notTaken: [{ kind: 'browser', id: 'web', reason: 'invalid' }]
  })
  expect(tabIds()).toHaveLength(3)
  expect(host.getWorkspaceSession().browserPagesByWorkspace?.web).toHaveLength(1)
})

it('leaves out a terminal whose old pane record is a pane of another terminal', () => {
  const pane = '22222222-2222-4222-8222-222222222222'
  const layout = stayed.terminalLayoutsByTabId.shell!
  host = open({
    tabsByWorktree: { 'app::/home/dev/app': [{ ...terminalTab, id: 'other', ptyId: 'p' }] },
    terminalLayoutsByTabId: {
      other: { root: { type: 'leaf', leafId: pane }, activeLeafId: pane, expandedLeafId: null }
    }
  })
  const session = {
    ...stayed,
    terminalLayoutsByTabId: { shell: { ...layout, titlesByLeafId: { [pane]: 'old' } } }
  }
  expect(host.parts.orcadStayedTabs.importStayedTabs({ ...request, session }).notTaken).toEqual([
    { kind: 'terminal', id: 'shell', reason: 'invalid' }
  ])
})

it('leaves out a terminal that names one pane twice', () => {
  const pane = { type: 'leaf' as const, leafId: LEAF }
  const root = { type: 'split' as const, direction: 'vertical' as const, first: pane, second: pane }
  const layout = { ...stayed.terminalLayoutsByTabId.shell!, root }
  const session = { ...stayed, terminalLayoutsByTabId: { shell: layout } }
  expect(host.parts.orcadStayedTabs.importStayedTabs({ ...request, session }).notTaken).toEqual([
    { kind: 'terminal', id: 'shell', reason: 'invalid' }
  ])
})

it('holds back a terminal the workspace itself still shows, so it can come later', () => {
  const layout = { ...stayed.terminalLayoutsByTabId.shell!, titlesByLeafId: { [LEAF]: 'host' } }
  host = open({
    tabsByWorktree: { [ID]: [{ ...terminalTab, ptyId: 'p' }] },
    terminalLayoutsByTabId: { shell: layout }
  })
  expect(host.parts.orcadStayedTabs.importStayedTabs(request).notTaken).toContainEqual({
    kind: 'terminal',
    id: 'shell',
    reason: 'has-own-tabs'
  })
})

it("keeps the host's own view of a file, and names a terminal only the tab bar has", () => {
  const path = file('a.txt').filePath
  host = open({ markdownFrontmatterVisible: { [path]: true } })
  const session = { ...stayed, markdownFrontmatterVisible: { [path]: false } }
  expect(host.parts.orcadStayedTabs.importStayedTabs({ ...request, session })).toEqual(TAKEN)
  expect(host.getWorkspaceSession().markdownFrontmatterVisible).toEqual({ [path]: true })

  host = open({ browserTabsByWorktree: { [ID]: [browserTab('own')] } })
  const barOnly = { ...stayed, tabsByWorktree: {}, openFilesByWorktree: {} }
  expect(
    host.parts.orcadStayedTabs.importStayedTabs({ ...request, session: barOnly }).notTaken
  ).toContainEqual({ kind: 'terminal', id: 'shell', reason: 'has-own-tabs' })
})

it('takes the tabs it held back on a repeat, once the workspace has none, and nothing closed since', () => {
  host = open({ tabsByWorktree: { [ID]: [{ ...terminalTab, id: 'own', ptyId: 'p' }] } })
  const closeAll = (): void => {
    host = open({}, { worktreeMeta: { ...host.getAllWorktreeMeta() } })
  }
  const send = () => host.parts.orcadStayedTabs.importStayedTabs(request)
  const heldBack = send().notTaken
  expect(heldBack?.map(({ id }) => id)).toEqual(['shell', 'web'])
  expect(send()).toEqual({ state: 'already-imported', notTaken: heldBack })

  closeAll()
  expect(send()).toEqual(TAKEN)
  const session = host.getWorkspaceSession()
  expect(tabIds()).toEqual(['shell'])
  expect(session.tabGroups?.[ID]).toMatchObject([{ id: 'g1', tabOrder: ['shell'] }])
  expect(session.browserTabsByWorktree?.[ID]?.map(({ id }) => id)).toEqual(['web'])
  expect(session.openFilesByWorktree?.[ID] ?? []).toEqual([])

  closeAll()
  expect(send()).toEqual({ state: 'already-imported', notTaken: [] })
  expect(tabIds()).toEqual([])
})

it('refuses a move or a project this host does not hold', () => {
  const refuse = (sent: Partial<typeof request>): void =>
    expect(() => host.parts.orcadStayedTabs.importStayedTabs({ ...request, ...sent })).toThrow(
      'orcad_migration_stayed_tabs_scope_invalid'
    )
  refuse({ migrationId: 'elsewhere' })
  refuse({ worktreeId: 'gone::/mnt/d/trees/one' })
  expect(host.getWorkspaceSession().unifiedTabs?.[ID]).toBeUndefined()
})
