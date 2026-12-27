import { expect, it, vi } from 'vitest'
import { isTopSessionScreen } from './use-session-route-request'

vi.mock('expo-router', () => ({}))
vi.mock('../transport/connection/client-context.web', () => ({}))

const session = (key: string, worktreeId: string) => ({
  key,
  name: '[hostId]/session/[worktreeId]',
  params: { hostId: 'host-1', worktreeId, paneKey: `pane-${key}` }
})

it('hands a notification to one screen when a chat is open over its own bot item', () => {
  const items = { key: 'items', name: '[hostId]/items/[worktreeId]', params: { hostId: 'host-1' } }
  const other = session('other', 'folder:other')
  const stack = [session('under', 'folder:bot'), items, session('over', 'folder:bot'), other]

  expect(isTopSessionScreen(stack, 'under')).toBe(false)
  expect(isTopSessionScreen(stack, 'over')).toBe(true)
  // Items covering the only session must not swallow the notification.
  expect(isTopSessionScreen(stack.slice(0, 2), 'under')).toBe(true)
  expect(isTopSessionScreen(stack, 'other')).toBe(true)
})
