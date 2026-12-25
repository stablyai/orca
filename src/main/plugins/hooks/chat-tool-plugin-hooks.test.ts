import { afterEach, expect, it } from 'vitest'
import type { AgentJournalToolCallItem } from '../../../shared/agent-session/journal/agent-session-journal-types'
import type { JournalWriterCommit } from '../../native-chat/agent-session-journal/writing/journal-writer-changes'
import { createChatToolPluginHooks } from './chat-tool-plugin-hooks'
import { setPluginHookRunner } from './plugin-hook-dispatch'

const record = {
  provider: 'gemini',
  location: {
    executionHostId: 'local',
    wslDistro: null,
    workspaceId: 'w1',
    workspaceKind: 'folder'
  }
} as const

function commit(
  body: AgentJournalToolCallItem,
  revision: number,
  itemId = 'tool:1',
  historyCatchUp = false
): JournalWriterCommit {
  return {
    publication: {
      ...(historyCatchUp ? { historyCatchUp: true as const } : {}),
      items: [
        {
          itemId,
          revision,
          body,
          sequence: revision,
          observedAt: revision,
          turnScope: { kind: 'turn', turnItemId: 'turn-1' }
        }
      ],
      cards: [],
      receipts: []
    },
    cursor: { epoch: 'e', sequence: revision },
    inputChanged: false,
    keys: [],
    items: [],
    inputKeys: [],
    effects: []
  }
}

afterEach(() => setPluginHookRunner(null))

it('reports the arguments an ACP call received after it started', async () => {
  const seen: [string, unknown][] = []
  setPluginHookRunner({
    wants: () => true,
    run: (event, payload) => {
      seen.push([event, payload])
      return Promise.resolve({ kind: 'continue', payload })
    }
  })
  const hooks = createChatToolPluginHooks(() => record)
  const call = { kind: 'tool-call', name: 'read', callId: 'c1' } as const
  const output = { head: 'ok', byteLength: 2, digest: 'd', truncated: false }

  hooks.observe('chat-1', commit({ ...call, input: undefined, state: 'running' }, 1))
  hooks.observe('chat-1', commit({ ...call, input: { path: '/a' }, state: 'completed', output }, 2))
  await new Promise((resolve) => setTimeout(resolve, 0))

  expect(seen.map(([event, payload]) => [event, payload])).toEqual([
    ['agent.tool.before', expect.objectContaining({ tool: 'read', input: null })],
    [
      'agent.tool.after',
      {
        agent: 'gemini',
        workspaceId: 'w1',
        chatId: 'chat-1',
        tool: 'read',
        input: { path: '/a' },
        callId: 'c1',
        output
      }
    ]
  ])
})

function recordHooks(): string[] {
  const seen: string[] = []
  setPluginHookRunner({
    wants: () => true,
    run: (event, payload) => {
      const chatId = typeof payload === 'object' && payload && 'chatId' in payload && payload.chatId
      const output = typeof payload === 'object' && payload && 'output' in payload ? ' +output' : ''
      seen.push(`${event} ${String(chatId)}${output}`)
      return Promise.resolve({ kind: 'continue', payload })
    }
  })
  return seen
}

const settle = () => new Promise((resolve) => setTimeout(resolve, 0))

it('reports a live call first seen finished once, but not one imported from history', async () => {
  const seen = recordHooks()
  const hooks = createChatToolPluginHooks(() => record)
  const done = { kind: 'tool-call', name: 'read', input: {}, state: 'completed' } as const

  hooks.observe('chat-1', commit(done, 4, 'tool:old', true))
  // Started and finished in one write: the first row Orca sees is already revision 2.
  hooks.observe('chat-1', commit(done, 2, 'tool:2'))
  hooks.observe('chat-1', commit(done, 3, 'tool:2'))
  await settle()

  expect(seen).toEqual(['agent.tool.before chat-1', 'agent.tool.after chat-1'])
})

it('closes the oldest open call past the bound, once, so tracking stays bounded', async () => {
  const seen = recordHooks()
  const hooks = createChatToolPluginHooks(() => record, { open: 1, finished: 8 })
  const running = { kind: 'tool-call', name: 'read', input: {}, state: 'running' } as const
  const output = { head: 'ok', byteLength: 2, digest: 'd', truncated: false }

  hooks.observe('chat-a', commit(running, 1))
  hooks.observe('chat-b', commit(running, 1))
  hooks.observe('chat-a', commit({ ...running, state: 'completed', output }, 2))
  hooks.observe('chat-a', commit(running, 3))
  await settle()

  expect(seen).toEqual([
    'agent.tool.before chat-a',
    'agent.tool.before chat-b',
    'agent.tool.after chat-a'
  ])
})
