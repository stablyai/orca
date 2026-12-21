import { expect, it } from 'vitest'
import type { AgentJournalRenderItem } from '../../../../../../shared/agent-session/journal/agent-session-journal-types'
import { nativeChatMailItemId } from './native-chat-mail-item'

function mail(itemId: string, ...messageIds: string[]): AgentJournalRenderItem {
  const messages = messageIds.map((messageId) => ({ messageId, runId: 'run_1', from: 'a' }))
  const orchestration = { message: 'mail-notice', mailbox: 'm', dispatchId: null, messages }
  const from = { kind: 'agent', senders: [], orchestration }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the lookup reads the id and source.
  return { itemId, body: { kind: 'message', from } } as unknown as AgentJournalRenderItem
}

it('finds the item that delivered a message, also one of several, and no other text', () => {
  const items = [mail('item-1', 'msg_a'), mail('item-2', 'msg_b', 'msg_c')]
  expect(nativeChatMailItemId(items, 'msg_c')).toBe('item-2')
  expect(nativeChatMailItemId(items, 'msg_')).toBeNull()
  expect(nativeChatMailItemId(items, 'item-1')).toBeNull()
  expect(nativeChatMailItemId(undefined, 'msg_a')).toBeNull()
})
