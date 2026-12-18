import { expect, it } from 'vitest'
import type { AgentShowResult } from '../../../../../shared/agent-conversations/agent-conversation-contracts'
import {
  itemTabChanged,
  confirmItemSession,
  itemPaneSleeping,
  itemLeafLive
} from './confirm-item-session'

const open: AgentShowResult = {
  kind: 'chat',
  orcaSessionId: 'chat-root',
  places: [],
  openPane: { worktreeId: 'folder:desk', paneKey: 'original' }
}
const current = () => false

it('rejects a chat closed after lookup even if its renderer tab is still present', async () => {
  const replies = [open, { ...open, openPane: null }]
  expect(await confirmItemSession(async () => replies.shift()!, current)).toBeNull()
})
it('rejects a terminal that sleeps or changes pane during lookup', async () => {
  const terminal: AgentShowResult = { ...open, kind: 'terminal' }
  const asleep = [terminal, { ...terminal, openPane: null }]
  expect(await confirmItemSession(async () => asleep.shift()!, current)).toBeNull()
  const moved = [
    terminal,
    { ...terminal, openPane: { worktreeId: 'folder:desk', paneKey: 'replacement' } }
  ]
  expect(await confirmItemSession(async () => moved.shift()!, current)).toBeNull()
})
it('discards a late answer after another navigation', async () => {
  let moved = false
  const pending = confirmItemSession(
    async () => open,
    () => moved
  )
  await Promise.resolve()
  moved = true
  expect(await pending).toBeNull()
  expect(await confirmItemSession(async () => open, current)).toEqual(open)
})

it('keeps sleep local to the addressed pane when a workspace is partially awake', () => {
  const records = {
    sleeping: { worktreeId: 'folder:desk', origin: 'worktree-sleep' },
    awake: { worktreeId: 'folder:desk', origin: 'live' }
  } as const
  expect(itemPaneSleeping(records, { worktreeId: 'folder:desk', paneKey: 'awake' })).toBe(false)
  expect(itemPaneSleeping(records, { worktreeId: 'folder:desk', paneKey: 'sleeping' })).toBe(true)
})

it('does not borrow a sibling PTY after a split exits', () => {
  expect(itemLeafLive(['b'], { second: 'b' }, 'first', 'a')).toBe(false)
  expect(itemLeafLive(['b'], { first: 'stale', second: 'b' }, 'first', 'a')).toBe(false)
  expect(itemLeafLive(['b'], { second: 'b' }, 'second', 'b')).toBe(true)
  expect(itemLeafLive(['b'], { second: 'b' }, 'second', 'a')).toBe(false)
})

it('retires the lookup on a new tab choice inside the original group', async () => {
  const group = { id: 'source', activeTabId: 'item' }
  const changed = itemTabChanged('source', [group])
  let groups = [group]
  const pending = confirmItemSession(
    async () => open,
    () => changed(groups)
  )
  groups = [{ ...group, activeTabId: 'newer' }]
  expect(await pending).toBeNull()
  expect(changed([{ id: 'other', activeTabId: 'newer' }, group])).toBe(false)
})
