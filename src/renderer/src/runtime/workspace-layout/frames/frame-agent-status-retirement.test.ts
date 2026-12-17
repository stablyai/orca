import { afterEach, describe, expect, it, vi } from 'vitest'
import { createTestStore } from '@/store/testing/app-store-test-fixture'
import { dropClosedTerminalTabs } from '../../../../../main/persistence/closed-terminal-tab-write-fence'
import { retireTerminalSurfaceFromPersistence } from '../../../../../main/runtime/terminal/surface/mobile-session-terminal-persistence-retirement'
import {
  chatPaneAddressTabId,
  chatPaneKey
} from '../../../../../shared/agent-session/view/chat-pane-address'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../../shared/execution-host/execution-host'
import {
  asLoaded,
  build,
  testContext
} from '../../../../../shared/workspace-layout/commands/workspace-layout-command.test-fixture'
import { projectLayoutGroups } from '../../../../../shared/workspace-layout/client-views/workspace-layout-group-projection'
import { saveWorkspaceLayout } from '../../../../../shared/workspace-layout/persistence/workspace-layout-save'
import { CLOSED_TERMINAL_TAB_TOMBSTONE_TTL_MS } from '../../../../../shared/workspace-layout/terminal-surfaces/closed-terminal-tab-tombstones'
import type { LayoutCommand } from '../../../../../shared/workspace-layout/workspace-layout-command-types'
import type { LayoutClosedTab } from '../../../../../shared/workspace-layout/workspace-layout-model'
import type { PublishedWorkspaceLayout } from '../../../../../shared/workspace-layout/published-layout/workspace-layout-published'
import type { WorkspaceLayoutChangeFrame } from '../../../../../shared/workspace-layout/published-layout/workspace-layout-stream-frames'
import { makePaneKey } from '../../../../../shared/workspace-layout/stable-pane-id'
import { composeWorktreeHostIdentity } from '../../../../../shared/worktree/host-qualified-identity'
import {
  loadMainLayoutModel,
  mainLayoutFrameSender,
  publishedLayoutsOf
} from '../testing/main-loaded-layout-frames.test-fixture'
import {
  openWorkspaceLayoutFrameSync,
  type WorkspaceLayoutFrameSync
} from './workspace-layout-frame-sync'

vi.mock('./runtime-layout-client', () => ({
  subscribeRuntimeLayout: () => ({ close: () => {} })
}))

vi.mock('@/lib/bot-group-room-sessions', async () => {
  const { structuredAgentSessionTabId } =
    await import('../../../../../shared/agent-session/view/chat-pane-address')
  return {
    botGroupRoomSessions: (roomId: string) =>
      roomId === 'room-1'
        ? [{ id: structuredAgentSessionTabId('member-session'), sessionId: 'member-session' }]
        : []
  }
})

const WORKSPACE = 'folder:release'
const WORKSPACE_HOST_ID = composeWorktreeHostIdentity('local', WORKSPACE)

type TestStore = ReturnType<typeof createTestStore>
type TestTab = { tabId: string; leafId: string; paneKey: string }

function testTab(tabId: string, digit: number): TestTab {
  const d = String(digit)
  const leafId = `${d.repeat(8)}-${d.repeat(4)}-4${d.repeat(3)}-8${d.repeat(3)}-${d.repeat(12)}`
  return { tabId, leafId, paneKey: makePaneKey(tabId, leafId) }
}

const WORKER = testTab('worker-tab', 1)
const MANUAL = testTab('manual-tab', 2)
const CLEANUP = testTab('cleanup-tab', 3)
const PTY_EXIT = testTab('pty-exit-tab', 4)
const REOPENED = testTab('reopened-tab', 5)
const HISTORY = testTab('history-tab', 6)
const PLAIN = testTab('plain-tab', 7)
const SIDE_GROUP = 'side-group'

const create = (tab: TestTab, groupId?: string): LayoutCommand => ({
  type: 'createTerminalTab',
  workspace: WORKSPACE,
  tabId: tab.tabId,
  leafId: tab.leafId,
  ...(groupId ? { groupId } : {}),
  ...(tab === WORKER ? { adopt: { ptyId: 'worker-pty', incarnationId: 'worker-incarnation' } } : {})
})

const close = (tab: TestTab, recordClose?: 'user' | 'cleanup'): LayoutCommand => ({
  type: 'closeTabs',
  workspace: WORKSPACE,
  tabIds: [tab.tabId],
  ...(recordClose ? { recordClose } : {})
})

/** Main's workspace with these tabs in its first group and those in a group beside it. */
function splitModel(
  context: ReturnType<typeof testContext>,
  windowTabs: readonly TestTab[],
  sideTabs: readonly TestTab[]
) {
  const { model } = build(
    context,
    windowTabs.map((tab) => create(tab))
  )
  const windowGroupId = model.workspaces[WORKSPACE]!.groups[0]!.id
  const split: LayoutCommand = {
    type: 'createEmptyGroup',
    workspace: WORKSPACE,
    groupId: SIDE_GROUP,
    split: { besideGroupId: windowGroupId, direction: 'right' }
  }
  const sides = sideTabs.map((tab) => create(tab, SIDE_GROUP))
  return { model: build(context, [split, ...sides], model).model, windowGroupId }
}

type WindowView = 'one group' | 'whole layout'

/** What main sends a window: the whole layout, or the window's share when another window holds the side group. */
function windowLayout(
  model: ReturnType<typeof build>['model'],
  view: WindowView,
  windowGroupId: string
): PublishedWorkspaceLayout {
  const layout = publishedLayoutsOf(model)[WORKSPACE]!
  return view === 'one group' ? projectLayoutGroups(layout, new Set([windowGroupId])) : layout
}

/** Main's layout of the workspace with these close records in place of its own. */
function withCloses(
  layout: PublishedWorkspaceLayout,
  closes: Record<string, LayoutClosedTab> | undefined
): PublishedWorkspaceLayout {
  const { closedTerminalTabs: _own, ...rest } = layout
  return closes ? { ...rest, closedTerminalTabs: closes } : rest
}

function reportDone(store: TestStore, tab: TestTab): void {
  store
    .getState()
    .setAgentStatus(
      tab.paneKey,
      { agentType: 'codex', state: 'done', prompt: 'Finished' },
      undefined,
      undefined,
      { worktreeId: WORKSPACE }
    )
}

/** Finished runs: each tab's Done row, completion marker and sleeping session, and the flag they raised. */
function seedFinishedRuns(
  store: TestStore,
  runs: readonly TestTab[],
  extra: { done?: readonly TestTab[]; bells?: readonly TestTab[] } = {}
): void {
  for (const tab of [...runs, ...(extra.done ?? [])]) {
    reportDone(store, tab)
  }
  store.setState({
    folderWorkspaces: [
      {
        id: 'release',
        projectGroupId: 'group-1',
        name: 'release',
        folderPath: '/workspace/release',
        linkedTask: null,
        comment: '',
        isArchived: false,
        isUnread: true,
        isPinned: false,
        sortOrder: 0,
        lastActivityAt: 0,
        createdAt: 0,
        updatedAt: 0
      }
    ],
    updateFolderWorkspace: vi.fn().mockResolvedValue(undefined),
    unreadAgentCompletionPanes: Object.fromEntries(
      runs.map((tab) => [tab.paneKey, 'agent-completion' as const])
    ),
    unreadTerminalTabs: Object.fromEntries((extra.bells ?? []).map((tab) => [tab.tabId, true])),
    workspaceUnreadRaisedByMarkers: { [WORKSPACE_HOST_ID]: true },
    sleepingAgentSessionsByPaneKey: Object.fromEntries(
      runs.map((tab) => [
        tab.paneKey,
        {
          paneKey: tab.paneKey,
          tabId: tab.tabId,
          worktreeId: WORKSPACE,
          agent: 'codex' as const,
          providerSession: { key: 'session_id' as const, id: `${tab.tabId}-session` },
          prompt: 'Finished',
          state: 'done' as const,
          capturedAt: 1,
          updatedAt: 1
        }
      ])
    )
  })
}

function expectRetired(store: TestStore, tab: TestTab): void {
  const state = store.getState()
  expect(state.tabsByWorktree[WORKSPACE]?.map((entry) => entry.id) ?? []).not.toContain(tab.tabId)
  expect(state.agentStatusByPaneKey.has(tab.paneKey)).toBe(false)
  expect([...state.agentStatusByPaneKey.projection.tabKeys(tab.tabId)]).toEqual([])
  expect(state.unreadAgentCompletionPanes[tab.paneKey]).toBeUndefined()
  expect(state.sleepingAgentSessionsByPaneKey[tab.paneKey]).toBeUndefined()
}

function expectKept(store: TestStore, tab: TestTab): void {
  const state = store.getState()
  expect(state.agentStatusByPaneKey.get(tab.paneKey)?.state).toBe('done')
  expect(state.unreadAgentCompletionPanes[tab.paneKey]).toBe('agent-completion')
  expect(state.sleepingAgentSessionsByPaneKey[tab.paneKey]?.tabId).toBe(tab.tabId)
}

describe('agent state of a terminal tab main closed', () => {
  let sync: WorkspaceLayoutFrameSync | undefined

  afterEach(() => sync?.close())

  const openSync = (store: TestStore, drawn: boolean): void => {
    sync = openWorkspaceLayoutFrameSync(store, {
      target: { kind: 'local' },
      draws: () => (key) => drawn && key === WORKSPACE
    })
    sync.start()
  }
  /** Frames cross IPC: the window never shares main's objects. */
  const receive = async (frame: WorkspaceLayoutChangeFrame): Promise<void> => {
    sync!.receive(structuredClone(frame))
    await Promise.resolve()
  }

  it.each([
    { drawn: true, sibling: 'no' },
    { drawn: false, sibling: 'no' },
    { drawn: true, sibling: 'a completion' },
    { drawn: false, sibling: 'a completion' },
    { drawn: false, sibling: 'a bell' }
  ] as const)(
    'retires only a confirmed close; drawn=$drawn, $sibling marker on a sibling',
    async ({ drawn, sibling }) => {
      const store = createTestStore()
      const context = testContext()
      const { model } = build(context, [create(WORKER), create(MANUAL)])
      const sender = mainLayoutFrameSender()
      openSync(store, drawn)
      await receive(sender.snapshot(publishedLayoutsOf(model)))
      seedFinishedRuns(store, sibling === 'a completion' ? [WORKER, MANUAL] : [WORKER], {
        done: sibling === 'a completion' ? [] : [MANUAL],
        bells: sibling === 'a bell' ? [MANUAL] : []
      })

      // An omission main did not record as a close (a held or moving tab) keeps its agent state.
      const shown = publishedLayoutsOf(model)[WORKSPACE]!
      await receive(
        sender.records(WORKSPACE, {
          ...shown,
          groups: shown.groups.map((group) => ({ ...group, tabIds: [WORKER.tabId] })),
          tabs: shown.tabs.filter((tab) => tab.entityId === WORKER.tabId)
        })
      )
      expect(store.getState().agentStatusByPaneKey.get(MANUAL.paneKey)?.state).toBe('done')

      const closed = build(context, [close(WORKER, 'user')], model).model
      await receive(sender.records(WORKSPACE, publishedLayoutsOf(closed)[WORKSPACE]!))
      // The released worker's last report can land after its tab is gone.
      reportDone(store, WORKER)

      expectRetired(store, WORKER)
      const state = store.getState()
      expect(state.agentStatusByPaneKey.get(MANUAL.paneKey)?.state).toBe('done')
      // The workspace stays unread while a tab main still lays out holds a marker, drawn or not.
      const held = sibling !== 'no'
      expect(state.workspaceUnreadRaisedByMarkers[WORKSPACE_HOST_ID]).toBe(held ? true : undefined)
      expect(state.folderWorkspaces[0]?.isUnread).toBe(held)
      expect(Boolean(state.unreadAgentCompletionPanes[MANUAL.paneKey])).toBe(
        sibling === 'a completion'
      )
      expect(Boolean(state.unreadTerminalTabs[MANUAL.tabId])).toBe(sibling === 'a bell')
    }
  )

  it.each([true, false])(
    'retires a close main made before the stream opened, on its first snapshot (drawn=%s)',
    async (drawn) => {
      const store = createTestStore()
      const context = testContext()
      const opened = build(context, [
        create(WORKER),
        create(MANUAL),
        create(CLEANUP),
        create(PTY_EXIT),
        create(REOPENED),
        create(HISTORY)
      ]).model
      // The session the window read: a long-closed tab, and the rest open with finished runs.
      const read = build(context, [close(HISTORY, 'user')], opened).model
      const kept = [MANUAL, CLEANUP, PTY_EXIT, REOPENED]
      seedFinishedRuns(store, [WORKER, ...kept])

      // Main closes tabs before the window's layout stream opens.
      const since = build(
        context,
        [
          close(WORKER, 'user'),
          close(CLEANUP, 'cleanup'),
          close(PTY_EXIT),
          close(REOPENED, 'user'),
          create(REOPENED)
        ],
        read
      ).model
      const layout = publishedLayoutsOf(since)[WORKSPACE]!
      // Only stored records from an older build carry a pty-exit close into main's layout.
      const published = withCloses(layout, {
        ...layout.closedTerminalTabs,
        [PTY_EXIT.tabId]: { closedAt: 1_700_000_000_000, reason: 'pty-exit' }
      })
      openSync(store, drawn)
      await receive(mainLayoutFrameSender().snapshot({ [WORKSPACE]: published }))
      reportDone(store, WORKER)

      expectRetired(store, WORKER)
      for (const tab of kept) {
        expectKept(store, tab)
      }
      const state = store.getState()
      // Retiring a tab with nothing left to retire would still evict a real close from this list.
      expect(Object.hasOwn(state.recentlyClosedAgentStatusTabIds, WORKER.tabId)).toBe(true)
      expect(Object.hasOwn(state.recentlyClosedAgentStatusTabIds, HISTORY.tabId)).toBe(false)
      expect(state.workspaceUnreadRaisedByMarkers[WORKSPACE_HOST_ID]).toBe(true)
    }
  )

  it.each([
    { gone: 'a cleanup close', frame: 'records', before: undefined, after: 'cleanup' },
    { gone: 'a pty-exit close', frame: 'records', before: undefined, after: 'pty-exit' },
    { gone: 'a user close listed before', frame: 'records', before: 'user', after: 'user' },
    { gone: 'a user close listed before', frame: 'snapshot', before: 'user', after: 'user' }
  ] as const)(
    'keeps the agent state of a tab gone with $gone, in a $frame frame',
    async ({ frame, before, after }) => {
      const store = createTestStore()
      const context = testContext()
      const { model } = build(context, [create(WORKER), create(MANUAL)])
      const sender = mainLayoutFrameSender()
      openSync(store, false)
      // A tab main lays out again under its closed id keeps its record.
      const shown = publishedLayoutsOf(model)[WORKSPACE]!
      await receive(
        sender.snapshot({
          [WORKSPACE]: withCloses(
            shown,
            before ? { [WORKER.tabId]: { closedAt: 1, reason: before } } : undefined
          )
        })
      )
      seedFinishedRuns(store, [WORKER])

      const gone = withCloses(
        publishedLayoutsOf(build(context, [close(WORKER)], model).model)[WORKSPACE]!,
        { [WORKER.tabId]: { closedAt: before ? 1 : 2, reason: after } }
      )
      await receive(
        frame === 'records'
          ? sender.records(WORKSPACE, gone)
          : sender.snapshot({ [WORKSPACE]: gone })
      )

      expectKept(store, WORKER)
      expect(store.getState().workspaceUnreadRaisedByMarkers[WORKSPACE_HOST_ID]).toBe(true)
    }
  )

  const windowCases = (['first snapshot', 'records'] as const).flatMap((frame) =>
    (['one group', 'whole layout'] as const).flatMap((view) =>
      [true, false].map((drawn) => ({ frame, view, drawn }))
    )
  )

  /** The window gets `before` as it opens and then `after`, or opens on `after` with the store seeded. */
  const followMain = async (
    store: TestStore,
    { frame, drawn }: { frame: 'first snapshot' | 'records'; drawn: boolean },
    sender: ReturnType<typeof mainLayoutFrameSender>,
    before: PublishedWorkspaceLayout,
    after: PublishedWorkspaceLayout,
    seed: () => void
  ): Promise<void> => {
    if (frame === 'first snapshot') {
      seed()
      openSync(store, drawn)
      await receive(sender.snapshot({ [WORKSPACE]: after }))
      return
    }
    openSync(store, drawn)
    await receive(sender.snapshot({ [WORKSPACE]: before }))
    seed()
    await receive(sender.records(WORKSPACE, after))
  }

  it.each(windowCases)(
    'keeps a tab reopened in a group another window draws; $frame frame, $view, drawn=$drawn',
    async ({ frame, view, drawn }) => {
      const store = createTestStore()
      const context = testContext()
      const { model, windowGroupId } = splitModel(context, [WORKER, MANUAL, REOPENED], [PLAIN])
      const reopened = build(
        context,
        [close(WORKER, 'user'), close(REOPENED, 'user'), create(REOPENED, SIDE_GROUP)],
        model
      ).model
      await followMain(
        store,
        { frame, drawn },
        mainLayoutFrameSender(),
        windowLayout(model, view, windowGroupId),
        windowLayout(reopened, view, windowGroupId),
        () => seedFinishedRuns(store, [WORKER, MANUAL, REOPENED])
      )
      reportDone(store, WORKER)

      expectRetired(store, WORKER)
      expectKept(store, MANUAL)
      expectKept(store, REOPENED)
      const state = store.getState()
      expect(Object.hasOwn(state.recentlyClosedAgentStatusTabIds, WORKER.tabId)).toBe(true)
      expect(Object.hasOwn(state.recentlyClosedAgentStatusTabIds, REOPENED.tabId)).toBe(false)
    }
  )

  const viewCases = (['one group', 'whole layout'] as const).flatMap((view) =>
    [true, false].map((drawn) => ({ view, drawn }))
  )

  it.each(
    (['its pty exit', 'a new user close'] as const).flatMap((ending) =>
      viewCases.map((entry) => ({ ...entry, ending }))
    )
  )(
    'a tab main loads reopened in a hidden group under its old close, then $ending; $view, drawn=$drawn',
    async ({ ending, view, drawn }) => {
      const store = createTestStore()
      const context = testContext()
      const { model } = splitModel(context, [WORKER, MANUAL, REOPENED], [PLAIN])
      const reopened = build(
        context,
        [close(REOPENED, 'user'), create(REOPENED, SIDE_GROUP)],
        model
      ).model
      const { closedAt } = reopened.workspaces[WORKSPACE]!.closedTerminalTabs![REOPENED.tabId]!
      // The saved session main loads: past its record's TTL, the write fence keeps the reopened row.
      const saved = dropClosedTerminalTabs(
        saveWorkspaceLayout(asLoaded(reopened)),
        closedAt + CLOSED_TERMINAL_TAB_TOMBSTONE_TTL_MS + 1
      )
      const loaded = loadMainLayoutModel(LOCAL_EXECUTION_HOST_ID, saved)
      const workspace = loaded.workspaces[WORKSPACE]!
      const windowGroupId = workspace.groups.find((group) =>
        group.tabOrder.includes(WORKER.tabId)
      )!.id
      const next =
        ending === 'its pty exit'
          ? loadMainLayoutModel(
              LOCAL_EXECUTION_HOST_ID,
              retireTerminalSurfaceFromPersistence(saved, {
                worktreeId: workspace.worktreeId,
                parentTabId: REOPENED.tabId,
                leafId: REOPENED.leafId,
                ptyId: 'reopened-pty'
              })
            )
          : build(context, [close(REOPENED, 'user')], loaded).model
      // Main lays the tab out no more either way; only the user's close records anew.
      const after = publishedLayoutsOf(next)[WORKSPACE]!
      expect(after.tabs.map((tab) => tab.entityId)).not.toContain(REOPENED.tabId)
      expect(after.closedTerminalTabs?.[REOPENED.tabId]?.closedAt === closedAt).toBe(
        ending === 'its pty exit'
      )

      const sender = mainLayoutFrameSender()
      seedFinishedRuns(store, [MANUAL, REOPENED])
      openSync(store, drawn)
      await receive(sender.snapshot({ [WORKSPACE]: windowLayout(loaded, view, windowGroupId) }))
      expectKept(store, REOPENED)
      await receive(sender.records(WORKSPACE, windowLayout(next, view, windowGroupId)))

      expectKept(store, MANUAL)
      if (ending === 'its pty exit') {
        expectKept(store, REOPENED)
      } else {
        expectRetired(store, REOPENED)
      }
      const state = store.getState()
      expect(Object.hasOwn(state.recentlyClosedAgentStatusTabIds, REOPENED.tabId)).toBe(
        ending === 'a new user close'
      )
      expect(state.workspaceUnreadRaisedByMarkers[WORKSPACE_HOST_ID]).toBe(true)
    }
  )

  it.each(
    (['first snapshot', 'records after an empty snapshot'] as const).flatMap((opening) =>
      (['its pty exit', 'a new user close'] as const).flatMap((ending) =>
        viewCases.map((entry) => ({ ...entry, opening, ending }))
      )
    )
  )(
    'a workspace first seen with a tab reopened under its old close, then $ending in one flush; $opening, $view, drawn=$drawn',
    async ({ opening, ending, view, drawn }) => {
      const store = createTestStore()
      const context = testContext()
      const { model } = splitModel(context, [WORKER, MANUAL, REOPENED], [PLAIN])
      const reopened = build(
        context,
        [close(REOPENED, 'user'), create(REOPENED, SIDE_GROUP)],
        model
      ).model
      const { closedAt } = reopened.workspaces[WORKSPACE]!.closedTerminalTabs![REOPENED.tabId]!
      // The saved session main loads: past its record's TTL, the write fence keeps the reopened row.
      const loaded = loadMainLayoutModel(
        LOCAL_EXECUTION_HOST_ID,
        dropClosedTerminalTabs(
          saveWorkspaceLayout(asLoaded(reopened)),
          closedAt + CLOSED_TERMINAL_TAB_TOMBSTONE_TTL_MS + 1
        )
      )
      // A close of a tab the first frame no longer lays out sits beside the old one.
      const first = build(context, [close(WORKER, 'user')], loaded).model
      const workspace = first.workspaces[WORKSPACE]!
      const windowGroupId = workspace.groups.find((group) =>
        group.tabOrder.includes(MANUAL.tabId)
      )!.id
      const next =
        ending === 'its pty exit'
          ? loadMainLayoutModel(
              LOCAL_EXECUTION_HOST_ID,
              retireTerminalSurfaceFromPersistence(saveWorkspaceLayout(asLoaded(first)), {
                worktreeId: workspace.worktreeId,
                parentTabId: REOPENED.tabId,
                leafId: REOPENED.leafId,
                ptyId: 'reopened-pty'
              })
            )
          : build(context, [close(REOPENED, 'user')], first).model
      const before = publishedLayoutsOf(first)[WORKSPACE]!
      const after = publishedLayoutsOf(next)[WORKSPACE]!
      expect(before.tabs.map((tab) => tab.entityId)).toContain(REOPENED.tabId)
      expect(before.tabs.map((tab) => tab.entityId)).not.toContain(WORKER.tabId)
      expect(after.tabs.map((tab) => tab.entityId)).not.toContain(REOPENED.tabId)
      expect(after.closedTerminalTabs?.[REOPENED.tabId]?.closedAt === closedAt).toBe(
        ending === 'its pty exit'
      )
      expect(after.closedTerminalTabs?.[WORKER.tabId]).toEqual(
        before.closedTerminalTabs?.[WORKER.tabId]
      )

      const sender = mainLayoutFrameSender()
      const runs = [WORKER, MANUAL, REOPENED]
      if (opening === 'first snapshot') {
        seedFinishedRuns(store, runs)
        openSync(store, drawn)
        sync!.receive(
          structuredClone(
            sender.snapshot({ [WORKSPACE]: windowLayout(first, view, windowGroupId) })
          )
        )
      } else {
        openSync(store, drawn)
        await receive(sender.snapshot({}))
        seedFinishedRuns(store, runs)
        sync!.receive(
          structuredClone(sender.records(WORKSPACE, windowLayout(first, view, windowGroupId)))
        )
      }
      // One task delivers both frames, so one flush follows them.
      sync!.receive(
        structuredClone(sender.records(WORKSPACE, windowLayout(next, view, windowGroupId)))
      )
      await Promise.resolve()

      expectRetired(store, WORKER)
      expectKept(store, MANUAL)
      if (ending === 'its pty exit') {
        expectKept(store, REOPENED)
      } else {
        expectRetired(store, REOPENED)
      }
      const state = store.getState()
      expect(Object.hasOwn(state.recentlyClosedAgentStatusTabIds, WORKER.tabId)).toBe(true)
      expect(Object.hasOwn(state.recentlyClosedAgentStatusTabIds, REOPENED.tabId)).toBe(
        ending === 'a new user close'
      )
      expect(state.workspaceUnreadRaisedByMarkers[WORKSPACE_HOST_ID]).toBe(true)
    }
  )

  it.each(viewCases)(
    'keeps a hidden tab closed and reopened in frames of one flush; $view, drawn=$drawn',
    async ({ view, drawn }) => {
      const store = createTestStore()
      const context = testContext()
      const { model, windowGroupId } = splitModel(context, [WORKER, MANUAL], [PLAIN, REOPENED])
      const closed = build(context, [close(REOPENED, 'user')], model).model
      const reopened = build(context, [create(REOPENED, SIDE_GROUP)], closed).model
      const sender = mainLayoutFrameSender()
      openSync(store, drawn)
      await receive(sender.snapshot({ [WORKSPACE]: windowLayout(model, view, windowGroupId) }))
      seedFinishedRuns(store, [MANUAL, REOPENED])

      // One task delivers both frames, so one flush follows them.
      sync!.receive(
        structuredClone(sender.records(WORKSPACE, windowLayout(closed, view, windowGroupId)))
      )
      sync!.receive(
        structuredClone(sender.records(WORKSPACE, windowLayout(reopened, view, windowGroupId)))
      )
      await Promise.resolve()

      expectKept(store, MANUAL)
      expectKept(store, REOPENED)
      expect(Object.hasOwn(store.getState().recentlyClosedAgentStatusTabIds, REOPENED.tabId)).toBe(
        false
      )
    }
  )

  it.each(
    windowCases.flatMap((entry) =>
      (['a completion', 'a bell'] as const).map((marker) => ({ ...entry, marker }))
    )
  )(
    'holds the unread flag until the last marker in main goes; $frame frame, $view, drawn=$drawn, $marker on a sibling in the other group',
    async ({ frame, view, drawn, marker }) => {
      const store = createTestStore()
      const context = testContext()
      const { model, windowGroupId } = splitModel(context, [WORKER, PLAIN], [MANUAL])
      const closed = build(context, [close(WORKER, 'user')], model).model
      const sender = mainLayoutFrameSender()
      await followMain(
        store,
        { frame, drawn },
        sender,
        windowLayout(model, view, windowGroupId),
        windowLayout(closed, view, windowGroupId),
        () =>
          seedFinishedRuns(store, marker === 'a completion' ? [WORKER, MANUAL] : [WORKER], {
            done: marker === 'a completion' ? [] : [MANUAL],
            bells: marker === 'a bell' ? [MANUAL] : []
          })
      )

      expectRetired(store, WORKER)
      let state = store.getState()
      expect(state.agentStatusByPaneKey.get(MANUAL.paneKey)?.state).toBe('done')
      expect(Boolean(state.unreadAgentCompletionPanes[MANUAL.paneKey])).toBe(
        marker === 'a completion'
      )
      expect(Boolean(state.unreadTerminalTabs[MANUAL.tabId])).toBe(marker === 'a bell')
      expect(state.workspaceUnreadRaisedByMarkers[WORKSPACE_HOST_ID]).toBe(true)
      expect(state.folderWorkspaces[0]?.isUnread).toBe(true)

      // The sibling's close takes the last marker main lays out, and the flag with it.
      const last = build(context, [close(MANUAL, 'user')], closed).model
      await receive(sender.records(WORKSPACE, windowLayout(last, view, windowGroupId)))

      expectRetired(store, MANUAL)
      state = store.getState()
      expect(state.unreadTerminalTabs[MANUAL.tabId]).toBeUndefined()
      expect(state.workspaceUnreadRaisedByMarkers[WORKSPACE_HOST_ID]).toBeUndefined()
      expect(state.folderWorkspaces[0]?.isUnread).toBe(false)
    }
  )

  it.each([
    { view: 'one group', ghost: false, held: false },
    { view: 'whole layout', ghost: false, held: false },
    // The cost of not knowing the hidden groups: a marker no layout here places may be theirs.
    { view: 'one group', ghost: true, held: true },
    { view: 'whole layout', ghost: true, held: false }
  ] as const)(
    "places markers of every tab kind in the window's layouts; $view, a marker on no laid-out tab: $ghost",
    async ({ view, ghost, held }) => {
      const store = createTestStore()
      const context = testContext()
      const OTHER = 'folder:other'
      const otherTerminal = testTab('other-tab', 8)
      const split = splitModel(context, [WORKER, PLAIN], [MANUAL])
      const model = build(
        context,
        [
          {
            type: 'createTerminalTab',
            workspace: OTHER,
            tabId: otherTerminal.tabId,
            leafId: otherTerminal.leafId
          },
          {
            type: 'openAgentSessionTab',
            workspace: OTHER,
            tabId: 'chat-tab',
            sessionId: 'chat-session',
            agent: 'codex'
          },
          { type: 'openRoomTab', workspace: OTHER, tabId: 'room-tab', botGroupId: 'room-1' }
        ],
        split.model
      ).model
      const closed = build(context, [close(WORKER, 'user')], model).model
      const layouts = (from: typeof model) => ({
        [WORKSPACE]: windowLayout(from, view, split.windowGroupId),
        [OTHER]: publishedLayoutsOf(from)[OTHER]!
      })
      const sender = mainLayoutFrameSender()
      openSync(store, false)
      await receive(sender.snapshot(layouts(model)))
      seedFinishedRuns(store, [WORKER])
      // Markers of a workspace whose layout this window has whole: terminal, chat and room member.
      const state = store.getState()
      store.setState({
        unreadTerminalTabs: {
          ...state.unreadTerminalTabs,
          [otherTerminal.tabId]: true,
          'chat-tab': true,
          [chatPaneAddressTabId('member-session')]: true,
          ...(ghost ? { 'ghost-tab': true } : {})
        },
        unreadAgentCompletionPanes: {
          ...state.unreadAgentCompletionPanes,
          [otherTerminal.paneKey]: 'agent-completion',
          [chatPaneKey('chat-session')]: 'agent-completion',
          [chatPaneKey('member-session')]: 'agent-completion'
        }
      })

      await receive(sender.records(WORKSPACE, layouts(closed)[WORKSPACE]))

      expectRetired(store, WORKER)
      const after = store.getState()
      expect(after.workspaceUnreadRaisedByMarkers[WORKSPACE_HOST_ID]).toBe(held ? true : undefined)
      expect(after.folderWorkspaces[0]?.isUnread).toBe(held)
      expect(after.unreadAgentCompletionPanes[chatPaneKey('member-session')]).toBe(
        'agent-completion'
      )
    }
  )

  it.each(
    [true, false].flatMap((drawn) =>
      (['a completion', 'a bell'] as const).map((marker) => ({ drawn, marker }))
    )
  )(
    "places a marker on a tab a paired server's frames draw; $marker there, drawn=$drawn",
    async ({ drawn, marker }) => {
      const store = createTestStore()
      const context = testContext()
      const PAIRED = 'folder:paired'
      const pairedTab = testTab('paired-tab', 9)
      const { model, windowGroupId } = splitModel(context, [WORKER, PLAIN], [MANUAL])
      const server = build(context, [
        {
          type: 'createTerminalTab',
          workspace: PAIRED,
          tabId: pairedTab.tabId,
          leafId: pairedTab.leafId
        }
      ]).model
      const sender = mainLayoutFrameSender()
      openSync(store, drawn)
      // The paired server's frames reach the same store through their own sync.
      const paired = openWorkspaceLayoutFrameSync(store, {
        target: { kind: 'local' },
        positionKey: 'paired-env',
        subscribeParams: { environmentId: 'paired-env' },
        draws: () => (key) => key === PAIRED
      })
      try {
        paired.start()
        paired.receive(
          structuredClone(mainLayoutFrameSender().snapshot(publishedLayoutsOf(server)))
        )
        await receive(
          sender.snapshot({ [WORKSPACE]: windowLayout(model, 'one group', windowGroupId) })
        )
        expect(store.getState().tabsByWorktree[PAIRED]?.map((tab) => tab.id)).toEqual([
          pairedTab.tabId
        ])
        seedFinishedRuns(store, [WORKER])
        const state = store.getState()
        store.setState(
          marker === 'a completion'
            ? {
                unreadAgentCompletionPanes: {
                  ...state.unreadAgentCompletionPanes,
                  [pairedTab.paneKey]: 'agent-completion'
                }
              }
            : { unreadTerminalTabs: { ...state.unreadTerminalTabs, [pairedTab.tabId]: true } }
        )

        const closed = build(context, [close(WORKER, 'user')], model).model
        await receive(sender.records(WORKSPACE, windowLayout(closed, 'one group', windowGroupId)))

        expectRetired(store, WORKER)
        const after = store.getState()
        expect(after.workspaceUnreadRaisedByMarkers[WORKSPACE_HOST_ID]).toBeUndefined()
        expect(after.folderWorkspaces[0]?.isUnread).toBe(false)
        expect(
          marker === 'a completion'
            ? after.unreadAgentCompletionPanes[pairedTab.paneKey] === 'agent-completion'
            : after.unreadTerminalTabs[pairedTab.tabId] === true
        ).toBe(true)
      } finally {
        paired.close()
      }
    }
  )
})
