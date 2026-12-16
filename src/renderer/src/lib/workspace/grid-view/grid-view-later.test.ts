import { afterEach, beforeEach, expect, it } from 'vitest'
import { useAppStore } from '@/store'
import {
  CLOSED,
  gridViewStore,
  isGridCellLater,
  noteGridCellTerminalInput,
  toggleGridCellLater
} from './grid-view-core-store'
import { clearGridCellLaterForChatSession } from './grid-view-store'
import { sidebarGridCellMark } from '@/components/sidebar/workspace-card/surface/sidebar-grid-cell-mark'

function stub<T>(value: unknown): T {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test fixture supplies only the tab fields the chat-session lookup reads.
  return value as T
}

const later = (id: string): boolean => isGridCellLater(gridViewStore.getState(), id)

beforeEach(() => {
  gridViewStore.setState({ ...CLOSED, columns: [['a'], ['b']] }, true)
  useAppStore.setState({ activeWorktreeId: 'a' })
})
afterEach(() => {
  gridViewStore.setState(CLOSED, true)
})

it('tagging a cell makes it "come back later" (yellow), and its sidebar badge too', () => {
  toggleGridCellLater('b')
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
  toggleGridCellLater('b')
  expect(later('b')).toBe(false)
})

it('viewing or activating the cell does not clear it', () => {
  toggleGridCellLater('b')
  useAppStore.setState({ activeWorktreeId: 'b' })
  gridViewStore.setState({ focused: true })
  gridViewStore.setState({ focused: false })
  expect(later('b')).toBe(true)
})

it('Enter typed in one of its terminals clears it; output or typing without Enter does not', () => {
  toggleGridCellLater('b')
  noteGridCellTerminalInput('b', 'ls', true)
  noteGridCellTerminalInput('b', 'agent output\r\n', false)
  expect(later('b')).toBe(true)
  noteGridCellTerminalInput('b', '\r', true)
  expect(later('b')).toBe(false)
})

it('a chat message sent from one of its tabs clears it', () => {
  toggleGridCellLater('b')
  useAppStore.setState({
    unifiedTabsByWorktree: stub({
      b: [{ id: 'chat-tab', entityId: 'session-1', contentType: 'agent-session' }]
    })
  })
  clearGridCellLaterForChatSession('other-session')
  expect(later('b')).toBe(true)
  clearGridCellLaterForChatSession('session-1')
  expect(later('b')).toBe(false)
})

it('a tag leaves with its cell', () => {
  toggleGridCellLater('b')
  gridViewStore.setState({ columns: [['a'], ['c']] })
  expect(later('b')).toBe(false)
})
