import { expect, it } from 'vitest'
import { WorkspaceChatRecords } from './workspace-chat-records'

it('gives no list of continuable chats while a saved one does not say where it belongs', async () => {
  const held = ['readable']
  const store = {
    listHeldSessionIds: () => held,
    conversationCount: () => 1,
    listConversations: () => [
      { sessionId: 'readable', location: { executionHostId: 'local', workspaceId: 'w' } }
    ]
  }
  const host = { hasSavedRecords: () => true, openRecords: async () => store }
  const records = new WorkspaceChatRecords(
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the listing uses only these members.
    host as unknown as ConstructorParameters<typeof WorkspaceChatRecords>[0],
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the listing resolves no location.
    {} as ConstructorParameters<typeof WorkspaceChatRecords>[1]
  )
  expect(await records.listContinuable()).toEqual([
    { sessionId: 'readable', workspaceId: 'w', name: null }
  ])
  held.push('unreadable')
  await expect(records.listContinuable()).rejects.toThrow('saved_chat_unreadable')
})
