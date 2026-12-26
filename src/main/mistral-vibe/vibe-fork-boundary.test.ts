import { expect, it } from 'vitest'
import { AgentConversationCopyError } from '../native-chat/conversation-adoption/agent-conversation-copy-error'
import { forkVibeConversation } from './vibe-fork-boundary'
import { vibeObject } from '../native-chat/transcript-history/mistral-vibe/vibe-wire-values'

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
  let attempt = 0
  await expect(
    forkVibeConversation(
      async (method, value) => {
        const params = vibeObject(value)
        switch (method) {
          case 'session/history/list':
            return { items: stores.get(String(params.sessionId)) }
          case 'session/read':
            return { state: { session: { status: {} } } }
          case 'session/fork': {
            const id = `copy-${++attempt}`
            stores.set(id, [
              user,
              { ...effect, state: { ...effect.state, outputText: 'different' } },
              assistant
            ])
            return { sourceSessionId: 'parent', state: { session: { id } } }
          }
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

it('maps a verified copy to its recreated turn and entry IDs', async () => {
  const parent = [
    {
      type: 'message',
      role: 'user',
      id: 'input',
      turnId: 'one',
      createdAt: 10,
      content: [{ type: 'text', text: 'Read it' }]
    },
    {
      type: 'message',
      role: 'assistant',
      id: 'reply',
      turnId: 'one',
      createdAt: 11,
      content: [{ type: 'text', text: 'Done' }]
    }
  ]
  const copy = parent.map((entry, i) => ({
    ...entry,
    id: `copy-${i}`,
    turnId: 'two',
    createdAt: 20 + i
  }))
  const result = await forkVibeConversation(
    async (method, value) => {
      switch (method) {
        case 'session/history/list':
          return { items: vibeObject(value).sessionId === 'parent' ? parent : copy }
        case 'session/read':
          return { state: { session: { status: {} } } }
        case 'session/fork':
          return { sourceSessionId: 'parent', state: { session: { id: 'child' } } }
        default:
          throw new Error(method)
      }
    },
    'parent',
    '/workspace',
    'one'
  )
  expect(result).toEqual({
    sessionId: 'child',
    mapping: {
      source: 'parent',
      target: 'child',
      entries: { input: 'copy-0' },
      turns: { input: ['copy-0', 'copy-0'], one: ['copy-0', 'copy-0'] },
      nativeTurns: { one: 'two' }
    }
  })
})
