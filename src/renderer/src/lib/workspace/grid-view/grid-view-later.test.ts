import { afterEach, beforeEach, expect, it } from 'vitest'
import { useAppStore } from '@/store'
import {
  CLOSED,
  gridViewStore,
  isWorkspaceLater,
  noteTerminalInputForLater,
  pruneGridView,
  toggleWorkspaceLater
} from './grid-view-core-store'
import {
  clearLaterForChatSession,
  closeGridView,
  removeWorkspaceFromGridView
} from './grid-view-store'
import { sidebarGridCellMark } from '@/components/sidebar/workspace-card/surface/sidebar-grid-cell-mark'

function stub<T>(value: unknown): T {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test fixture supplies only the tab fields the chat-session lookup reads.
  return value as T
}

const later = (id: string): boolean => isWorkspaceLater(gridViewStore.getState(), id)

beforeEach(() => {
  gridViewStore.setState({ ...CLOSED, columns: [['a'], ['b']] }, true)
  useAppStore.setState({ activeWorktreeId: 'a' })
})
afterEach(() => {
  gridViewStore.setState(CLOSED, true)
})

it('tagging a cell makes it "come back later" (yellow), and its sidebar badge too', () => {
  toggleWorkspaceLater('b')
  expect(later('b')).toBe(true)
  const mark = (unread: boolean) =>
    sidebarGridCellMark({
      gridViewAvailable: true,
      columns: [['a'], ['b']],
      activeWorkspaceId: 'a',
      workspaceId: 'b',
      unread,
      later: true
    })?.tone
  expect(mark(false)).toBe('later')
  // Unread output wins the badge, as it wins the header.
  expect(mark(true)).toBe('unread')
  toggleWorkspaceLater('b')
  expect(later('b')).toBe(false)
})

it('viewing or activating the cell does not clear it', () => {
  toggleWorkspaceLater('b')
  useAppStore.setState({ activeWorktreeId: 'b' })
  gridViewStore.setState({ focused: true })
  gridViewStore.setState({ focused: false })
  expect(later('b')).toBe(true)
})

it('Enter typed in one of its terminals clears it; output or typing without Enter does not', () => {
  toggleWorkspaceLater('b')
  noteTerminalInputForLater('b', 'ls', true)
  noteTerminalInputForLater('b', 'agent output\r\n', false)
  expect(later('b')).toBe(true)
  noteTerminalInputForLater('b', '\r', true)
  expect(later('b')).toBe(false)
})

it('a chat message sent from one of its tabs clears it', () => {
  toggleWorkspaceLater('b')
  useAppStore.setState({
    unifiedTabsByWorktree: stub({
      b: [{ id: 'chat-tab', entityId: 'session-1', contentType: 'agent-session' }]
    })
  })
  clearLaterForChatSession('other-session')
  expect(later('b')).toBe(true)
  clearLaterForChatSession('session-1')
  expect(later('b')).toBe(false)
})

it('a workspace outside the grid can be tagged, and Enter there clears it', () => {
  toggleWorkspaceLater('solo')
  expect(later('solo')).toBe(true)
  noteTerminalInputForLater('solo', '\r', true)
  expect(later('solo')).toBe(false)
})

it('a tag stays when its cell leaves the grid and when the view closes', () => {
  gridViewStore.setState({ columns: [['a'], ['b'], ['c']] })
  toggleWorkspaceLater('b')
  toggleWorkspaceLater('c')
  removeWorkspaceFromGridView('b')
  expect(later('b')).toBe(true)
  closeGridView()
  expect(gridViewStore.getState().columns).toEqual([])
  expect(later('b')).toBe(true)
  expect(later('c')).toBe(true)
})

it('pruning drops tags of workspaces that no longer exist, grid or not', () => {
  toggleWorkspaceLater('b')
  toggleWorkspaceLater('solo')
  toggleWorkspaceLater('gone')
  pruneGridView((id) => id !== 'gone')
  expect([later('b'), later('solo'), later('gone')]).toEqual([true, true, false])
  // The grid ends with one cell left; the surviving tags stay.
  pruneGridView((id) => id !== 'a')
  expect(gridViewStore.getState().columns).toEqual([])
  expect([later('b'), later('solo')]).toEqual([true, true])
})
