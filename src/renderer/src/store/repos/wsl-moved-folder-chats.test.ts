// A moved folder workspace has one key on both computers: its host's tabs and the chats kept here.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  createFakeLayoutStreams,
  runtimeEnvironment,
  runtimeStatusEntry,
  serverLayout,
  settle
} from '../../runtime/workspace-layout/server/testing/server-layout-frames.test-fixture'
import { createFakeServerMain } from '../../runtime/workspace-layout/server/testing/server-layout-editor-handover.test-fixture'
import { setPureClientPartitionFrozen } from '../../runtime/web-session-tabs-sync/frame-drawn/frame-drawn-server-workspace-set'
import type { LayoutCommand } from '#shared/workspace-layout/workspace-layout-command-types'

type Mocks = {
  streams: ReturnType<typeof createFakeLayoutStreams> | null
  server: ReturnType<typeof createFakeServerMain> | null
  calls: [target: string, tabId?: string][]
  closedInSavedLayout: string[]
  /** This computer's main has no chat host, and its tab list is from before the close. */
  noChatHost: boolean
}
const mocks = vi.hoisted((): Mocks => ({
  streams: null,
  server: null,
  calls: [],
  closedInSavedLayout: [],
  noChatHost: false
}))
vi.mock('../../runtime/workspace-layout/frames/runtime-layout-client', () => ({
  subscribeRuntimeLayout: (
    ...args: Parameters<ReturnType<typeof createFakeLayoutStreams>['subscribe']>
  ) => mocks.streams!.subscribe(...args)
}))
vi.mock('../../runtime/rpc/calls/runtime-rpc-call', async (original) => ({
  ...(await original<object>()),
  callRuntimeRpc: async (
    target: { kind: string },
    method: string,
    params: { command: LayoutCommand; tabId?: string }
  ) => {
    if (method === 'layout.apply' && target.kind === 'environment') {
      return mocks.server!.reply(params.command)
    }
    if (method === 'layout.apply' && params.command.type === 'closeTabs') {
      mocks.closedInSavedLayout.push(...params.command.tabIds)
    }
    if (method === 'session.tabs.close' || method === 'agentSession.close') {
      mocks.calls.push([target.kind, params.tabId])
    }
    if (mocks.noChatHost && method !== 'layout.apply') {
      if (method !== 'session.tabs.list') {
        throw new Error('structured_agent_session_unsupported')
      }
      return {
        worktree: 'folder:notes',
        publicationEpoch: 'before-the-close',
        snapshotVersion: 1,
        tabs: [{ type: 'agent-session', sessionId: 'kept', agent: 'claude', title: 'Claude Chat' }]
      }
    }
    return { closed: true }
  }
}))
import type { ExecutionHostId } from '#shared/execution-host/execution-host'
import type { WorkspaceSessionState } from '#shared/workspace-session/workspace-session-state-types'
import type { WslMovedProject } from '#shared/wsl-move/wsl-moved-project'
import type { PublishedTab } from '#shared/workspace-layout/published-layout/workspace-layout-published'
import type { FolderWorkspace } from '#shared/folder-workspaces/folder-workspace-types'
import type { ProjectGroup } from '#shared/project/groups/project-group-types'
import { installServerLayoutFrames } from '../../runtime/workspace-layout/server/server-layout-frames'
import { fetchWorkspaceSessionWithRuntimeHostOwners } from '../../lib/workspace/persistence/workspace-session-host-hydration'
import { buildWorkspaceSessionHostSnapshots } from '../../lib/workspace/persistence/workspace-session-host-persistence'
import { buildWorkspaceSessionPayload } from '../../lib/workspace/persistence/workspace-session'
import { subscribeWorkspaceSessionHostWrites } from '../../lib/workspace/persistence/workspace-session-host-write-subscriber'
import { AcknowledgedWorkspaceSessionEntries } from '../../lib/workspace/persistence/workspace-session-acknowledged-entries'
import { activateWslMovedWorkspace } from '../../lib/workspace/activation/wsl-moved-chat-activation'
import { createWorkspaceTabCloseCommands } from '../../lib/workspace/tabs/close/workspace-tab-close-commands'
import { captureWorkspaceChatDraftKeys } from '../slices/worktrees/teardown/removed-worktree-chat-drafts'
import { useAppStore } from '../index'
import { createWindowOwnershipMoveInRehydrator } from '@/app-shell/window-ownership/window-ownership-move-in-rehydrator'
import { setWindowOwnershipSnapshot } from '../../lib/workspace/ownership/window-ownership-client'
import { dropDepartedWslMovedFolderChats } from './wsl-moved-folder-chat-departure'
import { getDefaultWorkspaceSession } from '#shared/orca-profiles/constants'
import {
  readMovedInWslHostSession,
  showMovedInWslFolderChats,
  wslMovedFoldersUnsavedOnHost,
  wslMovedSessionReadApi
} from './wsl-moved-local-session-rows'
import {
  collectWslMovedWorkspaceKeysFromSession,
  selectWslMovedChatWorkspaces
} from './wsl-moved-projects'

const HOST: ExecutionHostId = 'runtime:wsl%3AUbuntu'
const KEY = 'folder:notes'
const moved: WslMovedProject = {
  kind: 'folder',
  id: 'notes',
  displayName: 'Notes',
  path: '\\\\wsl.localhost\\Ubuntu\\home\\dev\\notes',
  distro: 'Ubuntu',
  localChatIds: ['kept']
}

function partition(host: ExecutionHostId, chats: string[]): WorkspaceSessionState {
  return {
    activeRepoId: null,
    activeWorktreeId: null,
    activeTabId: null,
    tabsByWorktree: { [KEY]: [] },
    terminalLayoutsByTabId: {},
    unifiedTabs: {
      [KEY]: chats.map((entityId, sortOrder) => ({
        id: `tab-${entityId}`,
        entityId,
        groupId: `group-${host}`,
        worktreeId: KEY,
        contentType: 'agent-session' as const,
        agentSessionAgent: 'claude' as const,
        label: 'Claude Chat',
        customLabel: null,
        color: null,
        sortOrder,
        createdAt: 0,
        executionHostId: host
      }))
    },
    tabGroups: {
      [KEY]: [
        {
          id: `group-${host}`,
          worktreeId: KEY,
          activeTabId: `tab-${chats[0]}`,
          tabOrder: chats.map((id) => `tab-${id}`)
        }
      ]
    },
    tabGroupLayouts: { [KEY]: { type: 'leaf', groupId: `group-${host}` } }
  }
}

const hostChat = (entityId: string): PublishedTab => ({
  id: `tab-${entityId}`,
  kind: 'agent-session',
  entityId,
  executionHostId: 'local',
  customTitle: null,
  color: null,
  createdAt: 0
})
const hostLayout = (...chats: string[]) => ({
  ...serverLayout(chats.map(hostChat)),
  worktreeId: KEY
})
const splitHostLayout = () => ({
  ...hostLayout('host-1', 'host-2'),
  groups: [
    { id: 'group-a', tabIds: ['tab-host-1'] },
    { id: 'group-b', tabIds: ['tab-host-2'] }
  ],
  groupLayout: {
    type: 'split' as const,
    direction: 'horizontal' as const,
    first: { type: 'leaf' as const, groupId: 'group-a' },
    second: { type: 'leaf' as const, groupId: 'group-b' }
  }
})
/** This computer's saved rows: the kept chat and a terminal the move left behind. */
function localRowsWithTerminal(): WorkspaceSessionState {
  const local = partition('local', ['old', 'kept'])
  local.unifiedTabs![KEY]![0]!.contentType = 'terminal'
  return local
}
const ownedBy = (windowKey: string, hydrated = true) =>
  setWindowOwnershipSnapshot(
    { claims: [], ownerByWorkspace: { [`${HOST}|${KEY}`]: windowKey } },
    { hydrated }
  )
/** Each group's tab order. */
const chatsHere = () =>
  (useAppStore.getState().groupsByWorktree[KEY] ?? []).map(({ tabOrder }) => tabOrder)

let uninstall = (): void => {}

async function hydrate(
  onHost = () => partition(HOST, ['host-1', 'host-2']),
  local = () => partition('local', ['kept'])
): Promise<void> {
  const group: ProjectGroup = {
    id: 'g',
    name: 'g',
    parentPath: null,
    parentGroupId: null,
    createdFrom: 'manual',
    tabOrder: 0,
    isCollapsed: false,
    color: null,
    createdAt: 0,
    updatedAt: 0,
    executionHostId: HOST
  }
  const folder: FolderWorkspace = {
    id: 'notes',
    projectGroupId: 'g',
    name: 'Notes',
    folderPath: '/home/dev/notes',
    linkedTask: null,
    comment: '',
    isArchived: false,
    isUnread: false,
    isPinned: false,
    sortOrder: 0,
    lastActivityAt: 0,
    createdAt: 0,
    updatedAt: 0,
    executionHostId: HOST
  }
  useAppStore.setState({
    wslMovedProjects: [moved],
    projectGroups: [group],
    folderWorkspaces: [folder],
    runtimeEnvironments: [runtimeEnvironment('wsl:Ubuntu', 'r1', 1)]
  })
  const read = await fetchWorkspaceSessionWithRuntimeHostOwners(
    wslMovedSessionReadApi([moved], {
      get: async (hostId) => (hostId ? onHost() : local())
    }),
    [],
    [HOST]
  )
  const options = {
    wslMovedChatWorkspaceKeys: collectWslMovedWorkspaceKeysFromSession(
      read.session,
      [moved],
      read.runtimeHostIdByWorkspaceSessionKey
    )
  }
  useAppStore.getState().hydrateWorkspaceSession(read.session, { ...read, ...options })
  useAppStore.getState().hydrateEditorSession(read.session)
  useAppStore.getState().hydrateTabsSession(read.session, options)
}

async function connect(): Promise<void> {
  uninstall = installServerLayoutFrames(useAppStore)
  useAppStore.setState({
    runtimeStatusByEnvironmentId: new Map([['wsl:Ubuntu', runtimeStatusEntry('r1', true)]])
  })
  await settle()
  mocks.server!.connect(mocks.streams!.openTo('wsl:Ubuntu'))
  await settle()
}

const moveInRehydrator = (read: Parameters<typeof showMovedInWslFolderChats>[3]) =>
  createWindowOwnershipMoveInRehydrator({
    store: useAppStore,
    getSession: (hostId, options) => readMovedInWslHostSession([moved], hostId, options, read),
    unsaved: {
      among: (session, keys) => wslMovedFoldersUnsavedOnHost([moved], session, keys),
      show: (hostId, keys) => showMovedInWslFolderChats(useAppStore.getState, hostId, keys, read)
    },
    acknowledged: new AcknowledgedWorkspaceSessionEntries(),
    onResumeAfterHold: () => {},
    runHydration: (apply) => apply()
  })

beforeEach(() => {
  vi.stubGlobal('window', {
    api: {},
    dispatchEvent: () => true,
    addEventListener: () => {},
    removeEventListener: () => {}
  })
  mocks.streams = createFakeLayoutStreams()
  mocks.server = createFakeServerMain(mocks.streams, { [KEY]: hostLayout('host-1', 'host-2') })
  mocks.calls = []
  mocks.closedInSavedLayout = []
  mocks.noChatHost = false
})

afterEach(() => {
  uninstall()
  uninstall = () => {}
  setPureClientPartitionFrozen('wsl:Ubuntu', false)
  ownedBy('main')
  vi.unstubAllGlobals()
  useAppStore.setState(useAppStore.getInitialState(), true)
})

describe('a moved folder workspace', () => {
  it('shows the host’s tabs in order with the chat kept here, before and after the host answers', async () => {
    await hydrate()
    expect(chatsHere()).toEqual([['tab-host-1', 'tab-host-2', 'tab-kept']])
    await connect()
    expect(chatsHere()).toEqual([['tab-host-1', 'tab-host-2', 'tab-kept']])
    mocks.server!.change(KEY, hostLayout('host-2', 'host-1', 'host-3'))
    await settle()
    expect(
      chatsHere()
        .flat()
        .filter((id) => id !== 'tab-kept')
    ).toEqual(['tab-host-2', 'tab-host-1', 'tab-host-3'])
    expect(chatsHere().flat()).toContain('tab-kept')
  })

  it('keeps a chat saved without its computer’s name when the host’s tabs arrive', async () => {
    const local = partition('local', ['kept'])
    delete local.unifiedTabs![KEY]![0]!.executionHostId
    await hydrate(getDefaultWorkspaceSession, () => local)
    await connect()
    expect(chatsHere().flat().toSorted()).toEqual(['tab-host-1', 'tab-host-2', 'tab-kept'])
  })

  it('leaves a host’s chat saved among the local ones to the host’s list', async () => {
    const local = partition('local', ['kept', 'host-9'])
    local.unifiedTabs![KEY]![1]!.executionHostId = HOST
    await hydrate(getDefaultWorkspaceSession, () => local)
    await connect()
    expect(chatsHere().flat().toSorted()).toEqual(['tab-host-1', 'tab-host-2', 'tab-kept'])
  })

  const NOTE = '/home/dev/notes/note.txt'
  const texts = () => {
    const { openFiles, editorDrafts } = useAppStore.getState()
    return openFiles.map(({ id, filePath }) => [filePath, editorDrafts[id]])
  }
  const recoveredTexts = () =>
    Object.values(useAppStore.getState().strandedEditorDrafts)
      .flat()
      .map(({ dirtyDraftContent }) => dirtyDraftContent)
  /** Draws the folder with the unsaved text its move handed over; returns the host's layout without its tab. */
  async function showMovedNote(keptChats = ['kept']) {
    const environment = 'wsl:Ubuntu'
    const note = { relativePath: 'note.txt', worktreeId: KEY, language: 'plaintext' }
    const onHost = partition(HOST, ['host-1'])
    onHost.unifiedTabs![KEY]!.push({
      ...onHost.unifiedTabs![KEY]![0]!,
      id: 'tab-note',
      entityId: NOTE,
      contentType: 'editor',
      label: 'note.txt',
      sortOrder: 1
    })
    onHost.tabGroups![KEY]![0]!.tabOrder.push('tab-note')
    onHost.openFilesByWorktree = {
      [KEY]: [
        {
          ...note,
          filePath: NOTE,
          runtimeEnvironmentId: environment,
          dirtyDraftContent: 'typed',
          fromProjectMove: true
        }
      ]
    }
    const local = keptChats.length ? partition('local', keptChats) : getDefaultWorkspaceSession()
    // What this computer keeps on disk for a downgrade.
    local.openFilesByWorktree = {
      [KEY]: [{ ...note, filePath: `${moved.path}\\note.txt`, dirtyDraftContent: 'typed' }]
    }
    const layout = hostLayout('host-1')
    const listed: PublishedTab = { ...hostChat('note'), kind: 'editor', entityId: NOTE }
    mocks.server = createFakeServerMain(mocks.streams!, {
      [KEY]: {
        ...layout,
        tabs: [...layout.tabs, listed],
        groups: [{ ...layout.groups[0]!, tabIds: ['tab-host-1', 'tab-note'] }],
        editorFiles: [{ filePath: NOTE, relativePath: 'note.txt', language: 'plaintext' }]
      }
    })
    await hydrate(
      () => onHost,
      () => local
    )
    expect(texts()).toEqual([[NOTE, 'typed']])
    await connect()
    expect(texts()).toEqual([[NOTE, 'typed']])
    return { withoutNote: layout, onHost, local }
  }

  it.each([
    ['no second copy once another window has the folder', 'window-2', true, []],
    ['the text again while this window has the folder', 'main', true, ['typed']],
    ['the text again until the owners are known', 'window-2', false, ['typed']]
  ])(
    'shows the text the move handed over beside the kept chat; when its tab goes, %s',
    async (_name, owner, ownersKnown, recovered) => {
      const { withoutNote } = await showMovedNote()
      expect(chatsHere()).toEqual([['tab-host-1', 'tab-note', 'tab-kept']])

      ownedBy(owner, ownersKnown)
      mocks.server!.change(KEY, withoutNote)
      await settle()
      expect(texts()).toEqual([])
      expect(recoveredTexts()).toEqual(recovered)
    }
  )

  it.each([[['kept']], [[]]])(
    'recovers the moved text when the host closes its last tab, beside kept chats %j',
    async (kept) => {
      await showMovedNote(kept)
      ownedBy('main')
      mocks.server!.change(KEY, hostLayout())
      await settle()
      expect(recoveredTexts()).toEqual(['typed'])
    }
  )

  // Main takes the folder out of the window's frames before it tells the window who has it now.
  it.each([
    ['with a kept chat', ['kept']],
    ['with no kept chat', []]
  ])('hands the moved text over to a new window and back once, %s', async (_name, kept) => {
    const { onHost, local } = await showMovedNote(kept)
    ownedBy('main')
    useAppStore.setState({ workspaceSessionReady: true })
    const stopDeparture = dropDepartedWslMovedFolderChats(useAppStore.getState)
    const rehydrator = moveInRehydrator({
      get: async (id?: ExecutionHostId) => (id === HOST ? onHost : local)
    })
    try {
      mocks.server!.share(KEY, false)
      await settle()
      expect(recoveredTexts()).toEqual([])
      ownedBy('window-2')
      await settle()
      expect([chatsHere().flat(), texts(), recoveredTexts()]).toEqual([[], [], []])

      mocks.server!.share(KEY, true)
      await settle()
      ownedBy('main')
      await rehydrator.waitForWriteHold()
      await settle()
      expect([texts(), recoveredTexts()]).toEqual([[[NOTE, 'typed']], []])
      expect(chatsHere().flat()).toEqual([
        'tab-host-1',
        'tab-note',
        ...kept.map((id) => `tab-${id}`)
      ])
    } finally {
      rehydrator.dispose()
      stopDeparture()
    }
  })

  it('saves the kept chat in no host partition, on quit or as tabs change', async () => {
    await hydrate()
    const patched: string[] = []
    const record = async (patch: object, hostId?: ExecutionHostId) => {
      if (hostId === HOST) {
        patched.push(JSON.stringify(patch))
      }
    }
    let flushNow = async (): Promise<void> => {}
    const stop = subscribeWorkspaceSessionHostWrites({
      store: useAppStore,
      api: {
        get: async () => partition(HOST, []),
        patch: record,
        patchEntries: async (patch, hostId) => {
          await record(patch, hostId)
          return { status: 'applied' }
        }
      },
      acknowledged: new AcknowledgedWorkspaceSessionEntries(),
      onReady: (controls) => {
        flushNow = controls.flushNow
      }
    })
    useAppStore.setState({ workspaceSessionReady: true, hydrationSucceeded: true })
    await flushNow()
    useAppStore.getState().activateTab('tab-host-2', { worktreeId: KEY })
    await flushNow()
    stop()
    expect(patched.join()).toContain('tab-host-2')
    expect(patched.join()).not.toContain('tab-kept')

    const state = useAppStore.getState()
    const { snapshots } = buildWorkspaceSessionHostSnapshots(
      buildWorkspaceSessionPayload(state),
      state
    )
    const saved = snapshots.find(({ hostId }) => hostId === HOST)!.state
    expect(saved.unifiedTabs?.[KEY]?.map(({ id }) => id)).toEqual(['tab-host-1', 'tab-host-2'])
    expect(saved.tabGroups?.[KEY]?.map(({ tabOrder }) => tabOrder)).toEqual([
      ['tab-host-1', 'tab-host-2']
    ])
  })

  it('lists only the chat kept here under the moved project, and opens it', async () => {
    await hydrate()
    expect(
      selectWslMovedChatWorkspaces(useAppStore.getState()).flatMap(({ workspaces }) =>
        workspaces.flatMap(({ chats }) => chats.map(({ id }) => id))
      )
    ).toEqual(['tab-kept'])
    expect(activateWslMovedWorkspace(KEY, 'tab-kept')).toBe(true)
    expect(useAppStore.getState().groupsByWorktree[KEY]?.[0]?.activeTabId).toBe('tab-kept')
    const chat = partition('local', ['kept']).unifiedTabs![KEY]![0]!
    useAppStore.setState({ unifiedTabsByWorktree: { 'folder:other': [chat] } })
    expect(activateWslMovedWorkspace('folder:other', 'tab-kept')).toBe(false)
  })

  it('closes the kept chat on this computer only', async () => {
    await hydrate()
    await connect()
    useAppStore.getState().closeUnifiedTab('tab-kept')
    await settle()
    expect(chatsHere()).toEqual([['tab-host-1', 'tab-host-2']])
    expect(mocks.server!.sent).toEqual([])
    expect(mocks.calls).toEqual([['local', 'agent-session:kept']])
    expect(mocks.closedInSavedLayout).toEqual(['tab-kept'])
  })

  it('keeps a chat that never started closed when this computer still lists it', async () => {
    mocks.noChatHost = true
    await hydrate()
    await connect()
    useAppStore.getState().closeUnifiedTab('tab-kept')
    // The reopen loads its module first.
    await import('../../lib/agent-session/launch/structured-agent-session-launch-surface')
    await settle()
    expect(chatsHere()).toEqual([['tab-host-1', 'tab-host-2']])
  })

  // Close others and close all send one close per tab, as the tab bar does.
  it.each([
    ['a host tab', ['host-1'], ['tab-host-2', 'tab-kept']],
    ['the others of the kept chat', ['host-1', 'host-2'], ['tab-kept']],
    ['every tab', ['host-1', 'host-2', 'kept'], []]
  ])('closes %s on each tab’s own computer', async (_name, closing, left) => {
    await hydrate()
    await connect()
    const { closeItem } = createWorkspaceTabCloseCommands({
      worktreeId: KEY,
      groupTabs: useAppStore.getState().unifiedTabsByWorktree[KEY]!
    })
    for (const id of closing) {
      closeItem(`tab-${id}`, { skipRunningProcessConfirm: true })
    }
    await settle()
    expect(chatsHere().flat()).toEqual(left)
    expect(mocks.calls).toEqual(
      closing.map((id) => [id === 'kept' ? 'local' : 'environment', `agent-session:${id}`])
    )
    expect(mocks.closedInSavedLayout).toEqual(closing.includes('kept') ? ['tab-kept'] : [])
  })

  const hostTabs = ['tab-host-1', 'tab-host-2']
  it.each([
    ['its saved tabs', () => partition(HOST, ['host-1', 'host-2']), [[...hostTabs, 'tab-kept']]],
    [
      'its saved tabs and a dead copy of the chat',
      () => partition(HOST, ['kept', 'host-1', 'host-2']),
      [[...hostTabs, 'tab-kept']]
    ],
    ['nothing saved', getDefaultWorkspaceSession, [['tab-host-1'], ['tab-host-2', 'tab-kept']]],
    [
      'only another workspace saved',
      () => ({ ...getDefaultWorkspaceSession(), tabsByWorktree: { 'folder:other': [] } }),
      [['tab-host-1'], ['tab-host-2', 'tab-kept']]
    ]
  ])(
    'moves the kept chat to another window and back, the host having %s',
    async (_name, onHost, back) => {
      await hydrate()
      await connect()
      mocks.server!.change(KEY, splitHostLayout())
      await settle()
      useAppStore.getState().focusGroup(KEY, 'group-b')
      useAppStore.setState({ workspaceSessionReady: true })
      const stopDeparture = dropDepartedWslMovedFolderChats(useAppStore.getState)
      const read = {
        get: async (id?: ExecutionHostId) => (id === HOST ? onHost() : localRowsWithTerminal())
      }
      const rehydrator = moveInRehydrator(read)
      try {
        ownedBy('window-2')
        await settle()
        expect(chatsHere()).toEqual([['tab-host-1'], ['tab-host-2']])
        expect(useAppStore.getState().activeGroupIdByWorktree[KEY]).toBe('group-b')
        ownedBy('main')
        await rehydrator.waitForWriteHold()
        await settle()
        expect(chatsHere()).toEqual(back)
        expect(useAppStore.getState().activeGroupIdByWorktree[KEY]).toBe(
          back.length > 1 ? 'group-b' : `group-${HOST}`
        )
        useAppStore.getState().closeUnifiedTab('tab-kept')
        await settle()
        expect(mocks.calls).toEqual([['local', 'agent-session:kept']])
      } finally {
        rehydrator.dispose()
        stopDeparture()
        ownedBy('main')
      }
    }
  )

  it('drops the live tabs of a workspace that was not moved when the host has none saved', async () => {
    await hydrate()
    useAppStore.setState({ wslMovedProjects: [], workspaceSessionReady: true })
    const otherWorkspace = {
      ...getDefaultWorkspaceSession(),
      tabsByWorktree: { 'folder:other': [] }
    }
    const rehydrator = createWindowOwnershipMoveInRehydrator({
      store: useAppStore,
      getSession: async () => otherWorkspace,
      unsaved: {
        among: (session, keys) => wslMovedFoldersUnsavedOnHost([], session, keys),
        show: async () => {}
      },
      acknowledged: new AcknowledgedWorkspaceSessionEntries(),
      onResumeAfterHold: () => {},
      runHydration: (apply) => apply()
    })
    try {
      ownedBy('window-2')
      await settle()
      ownedBy('main')
      await rehydrator.waitForWriteHold()
      await settle()
      expect(chatsHere()).toEqual([])
    } finally {
      rehydrator.dispose()
      ownedBy('main')
    }
  })

  it('leaves a kept chat it already draws in place, and adds none once another window has the folder', async () => {
    await hydrate()
    await connect()
    const show = (read: () => Promise<WorkspaceSessionState>) =>
      showMovedInWslFolderChats(useAppStore.getState, HOST, [KEY], { get: read })
    mocks.server!.change(KEY, splitHostLayout())
    await settle()
    const drawn = chatsHere()
    const beside = drawn[0]!.includes('tab-kept') ? 'group-b' : 'group-a'
    useAppStore.getState().focusGroup(KEY, beside)
    useAppStore.getState().setTabCustomLabel('tab-kept', 'Renamed')
    await show(async () => partition('local', ['kept']))
    expect(chatsHere()).toEqual(drawn)
    expect(
      useAppStore.getState().unifiedTabsByWorktree[KEY]?.find(({ id }) => id === 'tab-kept')
    ).toMatchObject({ customLabel: 'Renamed' })

    const stopDeparture = dropDepartedWslMovedFolderChats(useAppStore.getState)
    try {
      await show(async () => {
        ownedBy('window-2')
        return partition('local', ['kept'])
      })
      expect(chatsHere()).toEqual([['tab-host-1'], ['tab-host-2']])
    } finally {
      stopDeparture()
      ownedBy('main')
    }
  })

  it('shows a kept chat once when the host lists its own copy', async () => {
    await hydrate()
    // A chat this computer could not list as kept here.
    useAppStore.setState({ wslMovedProjects: [{ ...moved, localChatIds: undefined }] })
    mocks.server = createFakeServerMain(mocks.streams!, { [KEY]: hostLayout('host-1', 'kept') })
    await connect()
    expect(chatsHere()).toEqual([['tab-host-1', 'tab-kept']])
  })

  it('keeps the chat when the host’s workspace is deleted', async () => {
    await hydrate()
    await connect()
    expect(
      captureWorkspaceChatDraftKeys(useAppStore.getState(), [
        { workspaceId: KEY, executionHostId: HOST }
      ]).conversations
    ).toHaveLength(2)
    await useAppStore.getState().deleteFolderWorkspace('notes', {
      executionHostId: HOST,
      remove: async () => true
    })
    expect(chatsHere()).toEqual([['tab-kept']])
    expect(mocks.calls).toEqual([])
  })
})
