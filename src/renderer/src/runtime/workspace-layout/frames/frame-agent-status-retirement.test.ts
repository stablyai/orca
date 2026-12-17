import { afterEach, describe, expect, it, vi } from 'vitest'
import { createTestStore } from '@/store/testing/app-store-test-fixture'
import {
  build,
  testContext
} from '../../../../../shared/workspace-layout/commands/workspace-layout-command.test-fixture'
import type { LayoutCommand } from '../../../../../shared/workspace-layout/workspace-layout-command-types'
import type { LayoutClosedTab } from '../../../../../shared/workspace-layout/workspace-layout-model'
import type { PublishedWorkspaceLayout } from '../../../../../shared/workspace-layout/published-layout/workspace-layout-published'
import type { WorkspaceLayoutChangeFrame } from '../../../../../shared/workspace-layout/published-layout/workspace-layout-stream-frames'
import { makePaneKey } from '../../../../../shared/workspace-layout/stable-pane-id'
import { composeWorktreeHostIdentity } from '../../../../../shared/worktree/host-qualified-identity'
import {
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

const create = (tab: TestTab): LayoutCommand => ({
  type: 'createTerminalTab',
  workspace: WORKSPACE,
  tabId: tab.tabId,
  leafId: tab.leafId,
  ...(tab === WORKER ? { adopt: { ptyId: 'worker-pty', incarnationId: 'worker-incarnation' } } : {})
})

const close = (tab: TestTab, recordClose?: 'user' | 'cleanup'): LayoutCommand => ({
  type: 'closeTabs',
  workspace: WORKSPACE,
  tabIds: [tab.tabId],
  ...(recordClose ? { recordClose } : {})
})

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
})
