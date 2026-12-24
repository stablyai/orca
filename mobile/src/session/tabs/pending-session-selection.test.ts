import { expect, it } from 'vitest'
import {
  createdSelection,
  LAUNCHED_SELECTION_SNAPSHOT_BUDGET,
  launchedSelection,
  pendingCreatedHandle,
  pinsLaunchedTerminal,
  retainUnpublishedPendingSelection
} from './pending-session-selection'
import type { MobileSessionTab } from './mobile-session-tabs'

const terminalTab: MobileSessionTab = {
  type: 'terminal',
  id: 'tab-1',
  title: 'codex',
  isActive: false,
  terminal: 'handle-1',
  parentTabId: 'parent-1'
}
const chatTab: MobileSessionTab = {
  type: 'agent-session',
  id: 'chat-1',
  title: 'Agent',
  sessionId: 'session-1',
  agent: 'antigravity',
  isActive: true
}
const opensAsChat = { isTabChatView: () => true }
const opensAsTerminal = { isTabChatView: () => false }

it('pins an explicit CLI pick only where the tab would open as a chat', () => {
  const picked = { ...launchedSelection('lock', {}), terminalView: true }
  expect(pinsLaunchedTerminal(picked, terminalTab, opensAsChat)).toBe(true)
  // Default View terminal, including Settings' chat switch turned off: nothing to pin.
  expect(pinsLaunchedTerminal(picked, terminalTab, opensAsTerminal)).toBe(false)
})

it('never pins without an explicit CLI pick', () => {
  expect(pinsLaunchedTerminal(launchedSelection('lock', {}), terminalTab, opensAsChat)).toBe(false)
})

it('holds a created terminal selection across lagging snapshots until the host lists it or budget expires', () => {
  let selection = createdSelection('tab-1', 'handle-1')
  expect(pendingCreatedHandle(selection)).toBe('handle-1')

  // Lagging snapshots lacking the new terminal decrement the budget without clearing the selection.
  for (let remaining = LAUNCHED_SELECTION_SNAPSHOT_BUDGET - 1; remaining > 0; remaining -= 1) {
    const retained = retainUnpublishedPendingSelection(selection, [chatTab])
    expect(retained.holding).toBe(true)
    expect(retained.expiredTabId).toBeNull()
    expect(retained.selection).toEqual({
      kind: 'terminal',
      handle: 'handle-1',
      tabId: 'tab-1',
      snapshotsLeft: remaining
    })
    selection = retained.selection!
  }

  // Once the host snapshot includes the created tab, the hold ends and the creation budget clears.
  const landed = retainUnpublishedPendingSelection(selection, [chatTab, terminalTab])
  expect(landed).toEqual({
    holding: false,
    selection: { kind: 'terminal', handle: 'handle-1', tabId: 'tab-1' },
    expiredTabId: null
  })
  expect(pendingCreatedHandle(landed.selection)).toBeNull()

  // Exhausting the final budget slot clears the hold and reports the expired tab id.
  const expired = retainUnpublishedPendingSelection(selection, [chatTab])
  expect(expired).toEqual({
    holding: false,
    selection: null,
    expiredTabId: 'tab-1'
  })
})
