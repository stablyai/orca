import { expect, it } from 'vitest'
import { launchedSelection, pinsLaunchedTerminal } from './pending-session-selection'
import type { MobileSessionTab } from './mobile-session-tabs'

const terminalTab: MobileSessionTab = {
  type: 'terminal',
  id: 'tab-1',
  title: 'codex',
  isActive: false,
  terminal: 'handle-1',
  parentTabId: 'parent-1'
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
