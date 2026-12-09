import { expect, it } from 'vitest'
import { AgentConversationCopyError } from '../native-chat/conversation-adoption/agent-conversation-copy-error'
import { forkVibeConversation } from './vibe-fork-boundary'
import { vibeObject } from './vibe-wire-values'

it('discards a fork that preserves the messages but changes the tool result', async () => {
  const user = {
    id: 'input',
    turnId: 'turn1',
    type: 'message',
    role: 'user',
    content: [{ type: 'text', text: 'Read it' }]
  }
  const assistant = {
    id: 'reply',
    turnId: 'turn1',
    type: 'message',
    role: 'assistant',
    content: [{ type: 'text', text: 'Done' }]
  }
  const effect = {
    id: 'read',
    turnId: 'turn1',
    type: 'effect',
    detail: { toolName: 'read_file' },
    state: { status: 'completed', outputText: 'original' }
  }
  const parent = [user, effect, assistant]
  const stores = new Map([['parent', parent]])
  await expect(
    forkVibeConversation(
      async (method, value) => {
        const params = vibeObject(value)
        switch (method) {
          case 'session/history/list':
            return { items: stores.get(String(params.sessionId)) }
          case 'session/read':
            return { state: { session: { status: {} } } }
          case 'session/fork':
            stores.set('copy', [
              user,
              { ...effect, state: { ...effect.state, outputText: 'different' } },
              assistant
            ])
            return { sourceSessionId: 'parent', state: { session: { id: 'copy' } } }
          case 'session/delete':
            return stores.delete(String(params.sessionId))
          default:
            throw new Error(method)
        }
      },
      'parent',
      '/workspace',
      'turn1'
    )
  ).rejects.toBeInstanceOf(AgentConversationCopyError)
  expect([...stores.keys()]).toEqual(['parent'])
})
