import { afterEach, expect, it, vi } from 'vitest'
import type { AgentStatusIpcPayload } from '../../../../shared/agent-status/contracts/agent-status-ipc-payload'
import type { RuntimeConstructionDependencies } from '../../construction/runtime-construction-dependencies'
import { publishHeadlessRuntimeGraph } from '../../session-graph/headless-runtime-graph'
import { setRuntimeDesktopSurface } from '../../construction/runtime-desktop-surface'
import {
  setupLayoutOwnerRuntime,
  setupTerminals,
  WORKTREE_ID
} from '../layout/orca-runtime-layout-owner-start-fixture'
import { registerBoundPty, withBoundPane } from '../layout/bind-first-pane.test-fixture'
import { storeOf } from '../layout/profile-session-store.test-fixture'

afterEach(() => {
  vi.useRealTimers()
})

it('publishes a rename and reset for a live terminal the open host window holds no pane for', async () => {
  const { runtime, session } = setupLayoutOwnerRuntime()
  setRuntimeDesktopSurface({
    showNotification: () => false,
    hasWindow: () => true,
    hasLiveRenderer: () => true,
    sendToWindow: () => true,
    requestRenderer: () => Promise.reject(new Error('unexpected renderer request'))
  })
  const tabId = '11111111-1111-4111-8111-111111111111'
  const leafId = '22222222-2222-4222-8222-222222222222'
  const handle = 'term_paired_title'
  const ptyId = 'pty-paired-title'
  const rowId = `${tabId}::${leafId}`
  runtime.attachWindow(1)
  registerBoundPty(runtime, ptyId, WORKTREE_ID, null, { tabId, leafId, terminalHandle: handle })
  // Main's tab carries the title the window shows (switch on, main binds the pane).
  const saved = session()
  storeOf(runtime)?.setWorkspaceSession?.({
    ...saved,
    tabsByWorktree: {
      ...saved.tabsByWorktree,
      [WORKTREE_ID]: (saved.tabsByWorktree[WORKTREE_ID] ?? []).map((tab) =>
        tab.id === tabId ? { ...tab, customTitle: 'Original title' } : tab
      )
    }
  })
  try {
    // Switch off the window publishes the rows; switch on main writes them and drops this frame.
    await runtime.syncWindowGraph(1, {
      tabs: [],
      leaves: [],
      mobileSessionTabs: [
        {
          worktree: WORKTREE_ID,
          publicationEpoch: 'paired-title',
          snapshotVersion: 1,
          activeGroupId: null,
          activeTabId: rowId,
          activeTabType: 'terminal',
          tabs: [
            {
              type: 'terminal',
              id: rowId,
              parentTabId: tabId,
              leafId,
              ptyId,
              title: 'Terminal',
              customTitle: 'Original title',
              isActive: true
            }
          ]
        }
      ]
    })
    const published = async () => {
      const result = await runtime.listMobileSessionTabs(`id:${WORKTREE_ID}`)
      const tab = result.tabs.find((entry) => entry.id === rowId)
      return {
        customTitle: tab?.type === 'terminal' ? tab.customTitle : undefined,
        publicationEpoch: result.publicationEpoch
      }
    }

    const before = await published()
    expect(before.customTitle).toBe('Original title')
    await runtime.renameTerminal(handle, ' Paired title ')
    // One publisher for the rows: a rename keeps their epoch, so clients take it as a newer version.
    expect(await published()).toEqual({
      customTitle: 'Paired title',
      publicationEpoch: before.publicationEpoch
    })
    await runtime.renameTerminal(handle, '   ')
    expect((await published()).customTitle).toBeNull()
  } finally {
    await runtime.onPtyExit(ptyId, 0)
    setRuntimeDesktopSurface(null)
  }
})

it.each([
  { tab: {}, processTitle: null, expected: 'workspace' },
  { tab: {}, processTitle: 'vim', expected: 'vim' },
  { tab: { quickCommandLabel: 'Dev server' }, processTitle: 'vim', expected: 'Dev server' },
  { tab: { customTitle: 'Build server' }, processTitle: 'vim', expected: 'Build server' },
  {
    tab: { customTitle: 'Build server' },
    processTitle: 'vim',
    rename: 'Renamed',
    expected: 'Renamed'
  },
  // A PTY reattached without its pane binding keeps its rename on itself, not on the saved tab.
  {
    tab: { customTitle: 'Build server' },
    processTitle: 'vim',
    rename: 'Renamed',
    unbound: true,
    expected: 'Renamed'
  }
])(
  "lists a terminal the window has not shown by its saved tab's name ($expected)",
  async ({ tab: savedTab, processTitle, rename, unbound, expected }) => {
    const { runtime, store, session } = setupLayoutOwnerRuntime()
    Object.assign(store, {
      getWorkspaceSessionHostIds: () => ['local'],
      getWorktreeMeta: () => undefined,
      getAllWorktreeMeta: () => ({})
    })
    const pane = {
      tabId: 'tab-unshown',
      leafId: '33333333-3333-4333-8333-333333333333',
      ptyId: `${WORKTREE_ID}@@unshown`,
      worktreeId: WORKTREE_ID
    }
    const bound = withBoundPane(session(), pane)
    store.setWorkspaceSession({
      ...bound,
      tabsByWorktree: {
        ...bound.tabsByWorktree,
        [WORKTREE_ID]: (bound.tabsByWorktree[WORKTREE_ID] ?? []).map((tab) =>
          tab.id === pane.tabId ? { ...tab, ...savedTab } : tab
        )
      }
    })
    runtime.registerPty(pane.ptyId, WORKTREE_ID, null, unbound ? undefined : pane)
    try {
      if (processTitle) {
        runtime.onPtyData(pane.ptyId, `\x1b]0;${processTitle}\x07`, 1)
      }
      runtime.attachWindow(1)
      // The first graph may predate the spawn (#7587); the second shows the window holds no pane.
      await runtime.syncWindowGraph(1, { tabs: [], leaves: [] })
      await runtime.syncWindowGraph(1, { tabs: [], leaves: [] })

      const listed = async () =>
        (await runtime.listTerminals(`id:${WORKTREE_ID}`)).terminals.find(
          (terminal) => terminal.ptyId === pane.ptyId
        )
      const handle = (await listed())?.handle
      if (rename && handle) {
        await runtime.renameTerminal(handle, rename)
      }
      expect(await listed()).toMatchObject({
        orphaned: false,
        title: expected
      })
    } finally {
      await runtime.onPtyExit(pane.ptyId, 0)
    }
  }
)

const LAUNCH_TITLE = 'worker-task_1'
type LaunchedPane = {
  runtime: Awaited<ReturnType<typeof setupTerminals>>['runtime']
  handle: string
  tabId: string
}
const nameTab = ({ runtime, tabId }: LaunchedPane) =>
  runtime.applyLayoutCommand({
    type: 'renameTab',
    workspace: WORKTREE_ID,
    tabId,
    kind: 'custom',
    title: 'Reviewer'
  })

it.each<{ change: string; apply: (pane: LaunchedPane) => Promise<unknown>; expected: string }>([
  { change: 'no rename', apply: async () => undefined, expected: LAUNCH_TITLE },
  {
    change: 'terminal.rename',
    apply: ({ runtime, handle }) => runtime.renameTerminal(handle, 'Reviewer'),
    expected: 'Reviewer'
  },
  { change: 'a tab-bar rename', apply: nameTab, expected: 'Reviewer' },
  {
    change: 'a reset rename',
    apply: async (pane) => {
      await pane.runtime.renameTerminal(pane.handle, 'Reviewer')
      await pane.runtime.renameTerminal(pane.handle, ' ')
    },
    expected: 'vim'
  },
  {
    change: 'terminal.rename in a split tab',
    apply: async ({ runtime, handle }) => {
      await runtime.splitTerminal(handle, {})
      await runtime.renameTerminal(handle, 'Reviewer')
    },
    expected: 'Reviewer'
  }
])(
  'lists a headless terminal launched with a title after $change as $expected, as show does',
  async ({ apply, expected }) => {
    const { runtime } = await setupTerminals(0)
    const { handle, tabId, ptyId } = await runtime.createTerminal(`id:${WORKTREE_ID}`, {
      title: LAUNCH_TITLE
    })
    publishHeadlessRuntimeGraph(runtime)

    await apply({ runtime, handle, tabId: tabId! })
    runtime.onPtyData(ptyId!, '\x1b]0;vim\x07', 1)

    const { terminals } = await runtime.listTerminals(`id:${WORKTREE_ID}`)
    const listed = terminals.find((terminal) => terminal.ptyId === ptyId)
    expect(listed?.title).toBe(expected)
    expect((await runtime.showTerminal(handle)).title).toBe(expected)
  }
)

it("renames one of two launched terminals sharing a tab and keeps the other one's name", async () => {
  const { runtime } = await setupTerminals(0)
  const first = await runtime.createTerminal(`id:${WORKTREE_ID}`, { title: 'worker-1' })
  const second = await runtime.createTerminal(`id:${WORKTREE_ID}`, { title: 'worker-2' })
  publishHeadlessRuntimeGraph(runtime)
  const listed = async (ptyId: string | null | undefined) => {
    const { terminals } = await runtime.listTerminals(`id:${WORKTREE_ID}`)
    return terminals.find((terminal) => terminal.ptyId === ptyId)!
  }
  const moved = await runtime.applyLayoutCommand({
    type: 'movePaneToTab',
    workspace: WORKTREE_ID,
    tabId: second.tabId!,
    leafId: (await listed(second.ptyId)).leafId,
    expectedPtyId: second.ptyId!,
    targetTabId: first.tabId!,
    targetLeafId: (await listed(first.ptyId)).leafId,
    side: 'right'
  })
  expect(moved.ok).toBe(true)

  await runtime.renameTerminal(first.handle, 'Reviewer')

  expect((await listed(first.ptyId)).title).toBe('Reviewer')
  expect((await listed(second.ptyId)).title).toBe('worker-2')
})

/** The phone's row for a terminal whose agent titles it, after a phone or CLI rename. */
async function phoneRowAfterRename(
  method: 'terminal.rename' | 'session.tabs.setTabProps',
  name: string,
  { windowClosed = false, deps }: { windowClosed?: boolean; deps?: RuntimeConstructionDependencies }
) {
  const { runtime, terminals, showInWindow } = await setupTerminals(1, deps)
  const terminal = terminals[0]!
  const ptyId = terminal.ptyId!
  await showInWindow(terminal.tabId!)
  if (windowClosed) {
    // Main keeps the panes without a window.
    runtime.markGraphUnavailable(1)
  }
  runtime.onPtyData(ptyId, '\x1b]0;⠋ Codex\x07', 1)
  await (method === 'terminal.rename'
    ? runtime.renameTerminal(terminal.handle, name)
    : runtime.setMobileSessionTabProps(`id:${WORKTREE_ID}`, {
        tabId: terminal.tabId!,
        customTitle: name
      }))
  // The agent keeps titling its terminal: a rename names the tab, it does not end the agent.
  runtime.onPtyData(ptyId, '\x1b]0;⠙ Codex\x07', 2)
  const { tabs } = await runtime.listMobileSessionTabs(`id:${WORKTREE_ID}`)
  return tabs.find((tab) => tab.type === 'terminal' && tab.ptyId === ptyId)
}

it.each([
  ['terminal.rename', false],
  ['session.tabs.setTabProps', false],
  ['terminal.rename', true],
  ['session.tabs.setTabProps', true]
] as const)(
  "keeps a renamed terminal's agent on the phone (%s, window closed: %s)",
  async (method, windowClosed) => {
    // No status hooks: the agent's terminal title is all the phone has to go on.
    expect(await phoneRowAfterRename(method, 'Release review', { windowClosed })).toMatchObject({
      customTitle: 'Release review',
      agentStatus: { state: 'working' }
    })
  }
)

it('keeps a hooked agent and its chat session on the phone when its terminal is renamed bash', async () => {
  const now = 1_700_000_000_000
  // The PTY's process start comes from the same pinned clock, so the hook row stays fresh.
  vi.useFakeTimers({ toFake: ['Date'], now })
  const hookRow: Omit<AgentStatusIpcPayload, 'paneKey'> = {
    agentType: 'codex',
    providerSession: { key: 'session_id', id: 'codex-session' },
    prompt: '',
    state: 'working',
    receivedAt: now,
    stateStartedAt: now,
    connectionId: null
  }
  const deps = {
    getAgentProviderSessionRowsForPane: (paneKey: string) => [{ ...hookRow, paneKey }]
  }

  const row = await phoneRowAfterRename('terminal.rename', 'bash', { deps })
  expect(row).toMatchObject({
    customTitle: 'bash',
    agentStatus: {
      state: 'working',
      providerSession: hookRow.providerSession
    }
  })
})
