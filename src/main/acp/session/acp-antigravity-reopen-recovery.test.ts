import { afterEach, expect, it } from 'vitest'
import { eventually } from '../../native-chat/agent-session-wire/host/testing/structured-agent-session-queued-message-rig-provider.test-fixture'
import { HOST_TEST_SESSION } from '../../native-chat/agent-session-wire/host/testing/structured-agent-session-host-test-data.test-fixture'
import { activeProviderContext } from '../../../shared/agent-session/conversation-context/agent-session-provider-context'
import type {
  AcpScriptedAgent,
  FakeFrame
} from '../process/testing/acp-scripted-agent.test-support'
import { openAntigravityChat } from './acp-antigravity-chat-rig.test-fixture'

const SAVED = 'saved-antigravity-session'
const REPLACEMENT = 'replacement-antigravity-session'
// Failures are remembered per chat and saved session for the app run, so each test saves its own.
const KEPT = 'kept-antigravity-session'
const MODEL = 'gemini-4-neon'
const configOptions = [
  {
    id: 'mode',
    category: 'mode',
    name: 'Permission mode',
    type: 'select' as const,
    currentValue: 'default',
    options: [{ value: 'default', name: 'Default' }]
  },
  {
    id: 'model',
    category: 'model',
    name: 'Model',
    type: 'select' as const,
    currentValue: MODEL,
    options: [{ value: MODEL, name: MODEL }]
  }
]
/** What a session open answers: the session it opened, if new, and its options. */
type SessionAnswer = { sessionId?: string; configOptions: typeof configOptions }

const disposals: (() => Promise<void>)[] = []
afterEach(async () => {
  for (const dispose of disposals.splice(0)) {
    await dispose()
  }
})

const methods = (agents: readonly AcpScriptedAgent[]) =>
  agents.map((agent) =>
    agent.frames.flatMap(({ method }) =>
      method === 'session/resume' || method === 'session/new' ? [method] : []
    )
  )

const savedHandle = (chat: Awaited<ReturnType<typeof openAntigravityChat>>) =>
  activeProviderContext(chat.rig.store.getRecord(HOST_TEST_SESSION)!).head?.handle.nativeId

it('replaces a saved session whose reopen ended the agent only on a later send, carrying the chat', async () => {
  let reopen: 'exits' | 'answers' = 'answers'
  const chat = await openAntigravityChat(disposals, (agent, index, child) => {
    agent.on('session/new', (frame) =>
      agent.reply(frame, { sessionId: index === 0 ? SAVED : REPLACEMENT, configOptions })
    )
    agent.on('session/set_config_option', (frame) => agent.reply(frame, { configOptions }))
    agent.on('session/resume', (frame) =>
      reopen === 'exits' ? child().exit() : agent.reply(frame, { configOptions })
    )
  })
  const first = chat.send('Remember the word teal.', MODEL)
  expect(await first.result).toMatchObject({ ok: true })
  await chat.finishTurn(chat.agents[0]!, first.id)
  await chat.rig.host.close(HOST_TEST_SESSION, 'evict')

  reopen = 'exits'
  const failed = chat.send('Which word?', MODEL)
  expect(await failed.result).toMatchObject({ ok: true })
  await eventually(async () => {
    expect(await chat.rig.submission(failed.id)).toMatchObject({ dispatchState: 'rejected' })
  })
  // The failed send opened no new session and the chat still saves the one it had.
  expect(methods(chat.agents).slice(1).flat()).not.toContain('session/new')
  expect(savedHandle(chat)).toBe(SAVED)

  // A later send replaces the saved session without reopening it, carrying the chat's history.
  reopen = 'answers'
  const resent = chat.send('Which word did I ask you to remember?', MODEL)
  expect(await resent.result).toMatchObject({ ok: true })
  await eventually(() => expect(chat.agents).toHaveLength(3))
  const replacing = chat.agents[2]!
  const prompt = await chat.request(replacing, 'session/prompt')
  expect(methods([replacing])).toEqual([['session/new']])
  expect(JSON.stringify(prompt.params)).toContain('Remember the word teal.')
  await chat.finishTurn(replacing, resent.id)
  expect(savedHandle(chat)).toBe(REPLACEMENT)
})

it('opens one replacement for a send after a repeated outage, and keeps the saved session when that fails too', async () => {
  let outage = false
  const chat = await openAntigravityChat(disposals, (agent) => {
    const answer = (frame: FakeFrame, result: SessionAnswer) =>
      outage
        ? agent.fail(frame, -32603, 'Internal error', { errorName: 'ServerUnavailable' })
        : agent.reply(frame, result)
    agent.on('session/new', (frame) => answer(frame, { sessionId: KEPT, configOptions }))
    agent.on('session/set_config_option', (frame) => agent.reply(frame, { configOptions }))
    agent.on('session/resume', (frame) => answer(frame, { configOptions }))
  })
  const first = chat.send('Remember the word teal.', MODEL)
  expect(await first.result).toMatchObject({ ok: true })
  await chat.finishTurn(chat.agents[0]!, first.id)
  await chat.rig.host.close(HOST_TEST_SESSION, 'evict')

  outage = true
  const rejected = async (id: string) => {
    await eventually(async () => {
      expect(await chat.rig.submission(id)).toMatchObject({ dispatchState: 'rejected' })
    })
    return chat.rig.submission(id)
  }
  const kept = chat.send('Still there?', MODEL)
  expect(await kept.result).toMatchObject({ ok: true })
  await rejected(kept.id)
  expect(methods(chat.agents.slice(1))).toEqual([
    ['session/resume', 'session/resume', 'session/resume']
  ])

  const resent = chat.send('Still there?', MODEL)
  expect(await resent.result).toMatchObject({ ok: true })
  expect(await rejected(resent.id)).toMatchObject({
    reason: "Antigravity couldn't start. Send your message to try again.",
    rejection: {
      kind: 'startFailed',
      detail: { text: expect.stringContaining('ServerUnavailable') }
    }
  })
  expect(methods(chat.agents.slice(2))).toEqual([
    ['session/resume', 'session/resume', 'session/resume', 'session/new']
  ])
  expect(savedHandle(chat)).toBe(KEPT)
})
