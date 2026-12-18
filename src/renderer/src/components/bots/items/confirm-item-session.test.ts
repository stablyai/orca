import { expect, it } from 'vitest'
import type { AgentShowResult } from '../../../../../shared/agent-conversations/agent-conversation-contracts'
import { confirmItemSession, itemPaneSleeping } from './confirm-item-session'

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
