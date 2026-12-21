import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { MAIN_WINDOW_KEY } from '../../../../shared/window-ownership/window-claims'
import { applyWorkspaceLayoutRecordChange } from '../../../../shared/workspace-layout/published-layout/workspace-layout-records'
import type { PublishedWorkspaceLayout } from '../../../../shared/workspace-layout/published-layout/workspace-layout-published'
import {
  LEAF_A,
  PTY_A,
  TAB_ID,
  WORKTREE_ID,
  setupMainOwnedWorkspace
} from '../../terminal/layout/main-owned-workspace-runtime-fixture'

beforeEach(() => {
  vi.spyOn(Date, 'now').mockReturnValue(1_750_000_000_000)
})
afterEach(() => {
  vi.restoreAllMocks()
})

it('delivers a handle close to the open window and a reconnecting window without publishing private records to other clients', async () => {
  const { runtime, handleOf, session } = await setupMainOwnedWorkspace()
  const paneKey = `${TAB_ID}:${LEAF_A}`
  const capture = await runtime.applyLayoutCommand({
    type: 'sleep',
    workspace: WORKTREE_ID,
    tabId: TAB_ID,
    recordOnly: true,
    records: [
      {
        paneKey,
        tabId: TAB_ID,
        worktreeId: WORKTREE_ID,
        agent: 'claude',
        providerSession: { key: 'session_id', id: 'worker-chat' },
        prompt: 'worker task',
        state: 'working',
        origin: 'live',
        capturedAt: 1000,
        updatedAt: 1000
      }
    ]
  })
  expect(capture.ok).toBe(true)
  expect(session().sleepingAgentSessionsByPaneKey?.[paneKey]).toBeDefined()

  let drawn: PublishedWorkspaceLayout | undefined
  const positions: number[] = []
  const publicEvents: unknown[] = []
  const shared = runtime.subscribeWorkspaceLayouts((event) => publicEvents.push(event))
  const remote = runtime.subscribeWorkspaceLayouts((event) => publicEvents.push(event), {
    remote: true
  })
  const window = runtime.subscribeWorkspaceLayoutsForWindow(MAIN_WINDOW_KEY, (event) => {
    if (event.type === 'records') {
      positions.push(event.seq)
      for (const change of event.workspaces) {
        if (change.key === WORKTREE_ID) {
          drawn = applyWorkspaceLayoutRecordChange(drawn, change)
        }
      }
    }
  })
  drawn = window.snapshot.find(({ key }) => key === WORKTREE_ID)?.layout
  expect(drawn?.tabs.map((tab) => tab.entityId)).toEqual([TAB_ID])
  // Both worker-release and terminal.close enter here.
  const closed = await runtime.closeTerminal(handleOf(PTY_A))
  window.unsubscribe()
  shared.unsubscribe()
  remote.unsubscribe()
  expect(positions).toEqual([window.seq + 1])
  expect(publicEvents.length).toBeGreaterThan(0)
  expect(JSON.stringify(publicEvents)).not.toContain('closedTerminalTabs')
  expect(closed.ptyKilled).toBe(true)
  expect(session().sleepingAgentSessionsByPaneKey?.[paneKey]).toBeUndefined()
  expect(session().closedTerminalTabTombstonesByTabId?.[TAB_ID]?.reason).toBe('user')
  expect(drawn?.tabs).toEqual([])
  const reopened = runtime.subscribeWorkspaceLayoutsForWindow(MAIN_WINDOW_KEY, () => {})
  const other = runtime.subscribeWorkspaceLayouts(() => {})
  reopened.unsubscribe()
  other.unsubscribe()
  expect(other.snapshot[0]?.layout).not.toHaveProperty('closedTerminalTabs')
  const close = { closedTerminalTabs: { [TAB_ID]: { reason: 'user' } } }
  expect(drawn).toMatchObject(close)
  expect(reopened.snapshot[0]?.layout).toMatchObject(close)
})
