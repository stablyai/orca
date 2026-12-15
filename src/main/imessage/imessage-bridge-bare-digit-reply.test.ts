import { afterEach, expect, it, vi } from 'vitest'
import type { ConversationWatchListener } from '../external-conversations/external-conversation-events'
import { createIMessageBridge } from './imessage-bridge'
import { disconnect } from './imessage-state'
import { workerCommands } from './imessage-worker'
import { fixture, start } from './self-chat.test-fixture'

vi.mock('./imessage-switch', () => ({ requireIMessageHost: () => {} }))

let stop = () => {}
afterEach(() => stop())

async function ownerChat() {
  const { reader, add } = fixture()
  disconnect(reader.state, reader.connection, reader.target)
  const call = workerCommands(
    reader.state,
    reader.path,
    async () => {},
    () => start
  )
  const { binding } = await call({
    kind: 'open',
    setup: { ...reader.target, botId: 'scout', address: 'self@example.test' }
  })
  const turns: string[] = []
  let emit: ConversationWatchListener = () => {}
  const bridge = createIMessageBridge(binding!, {
    bot: () => ({ id: 'scout', name: 'Scout', agent: 'claude', members: [], paused: false }),
    call,
    host: () => ({}),
    journal: () => null,
    now: () => start,
    seam: {
      signal: new AbortController().signal,
      watch: (_, listener) => {
        emit = listener
        return () => {}
      },
      linkedChat: () => null,
      start: async (_, conversation, _id, input) => {
        turns.push(input.prompt)
        return { conversation, initial: { outcome: 'accepted' } }
      },
      send: async () => ({ outcome: 'accepted' }),
      answer: async () => ({ outcome: 'accepted' }),
      cancel: async () => ({ outcome: 'accepted' })
    }
  })
  stop = () => bridge.stop()
  const conversation = {
    source: 'imessage' as const,
    externalId: `imessage:${binding!.generation}`
  }
  const openPrompt = () =>
    emit({
      kind: 'prompt',
      conversation,
      paneKey: 'chat',
      worktreeId: 'workspace',
      prompt: {
        kind: 'approval',
        raisedBy: 'conversation',
        promptId: 'p',
        tool: 'build',
        options: [
          { id: 'allow', label: 'Allow' },
          { id: 'deny', label: 'Deny' }
        ]
      }
    })
  // Each message is polled on its own; a swallowed one is acknowledged and never comes back.
  const send = async (text: string) => {
    add(text, 0, start)
    await bridge.poll()
  }
  return { turns, send, openPrompt }
}

it.each(['2', '1 more', '2 please', '1 thanks'])(
  'delivers "%s" to the agent when no prompt is open',
  async (reply) => {
    const { turns, send } = await ownerChat()
    await send('Fix the login bug')
    await send(reply)
    await send('after')
    expect(turns).toEqual(['Fix the login bug', reply, 'after'])
  }
)

it('still drops stray answers while a prompt is open', async () => {
  const { turns, send, openPrompt } = await ownerChat()
  openPrompt()
  await send('1')
  await send('1 INVALID')
  await send('after')
  expect(turns).toEqual(['after'])
})

it('still drops an expired prompt answer when no prompt is open', async () => {
  const { turns, send } = await ownerChat()
  await send('2 A1B2C3')
  await send('after')
  expect(turns).toEqual(['after'])
})
