import { afterEach, expect, it } from 'vitest'
import { CODEBUDDY_LAUNCH_SPEC } from '../../codebuddy/codebuddy-acp-launch-spec'
import { optionRefreshHost } from '../../native-chat/agent-session-wire/host/testing/structured-agent-session-option-refresh.test-fixture'
import { readAcpLiveOptions } from '../options/acp-live-options'
import { tick, type FakeFrame } from '../process/testing/acp-scripted-agent.test-support'
import { acpStructuredAgentDefinition } from './acp-structured-agent-definitions'
import { isAcpReadySession } from './children/acp-structured-child'
import {
  acquireScriptedAcpRun,
  removeScriptedAcpRunFolders
} from './testing/acp-scripted-run.test-fixture'

afterEach(removeScriptedAcpRunFolders)

const STEER = 'session/steer'
const TEXT = 'Also check the print layout.'
const FOLLOW_UP = { clientMessageId: 'follow-up' }
const DELIVERED = { ...FOLLOW_UP, providerIdentity: expect.anything() }

type ScriptedRun = NonNullable<Parameters<typeof acquireScriptedAcpRun>[0]['script']>

/** `steers`: false for a CLI before 2.134.0, which has no `session/steer`. */
async function openCodeBuddy(
  steers: boolean,
  prepare?: (child: Parameters<ScriptedRun>[0]) => void
) {
  const steerFrames: FakeFrame[] = []
  const { session, opened, agent, settled, lifecycleEvents } = await acquireScriptedAcpRun({
    toolFree: false,
    spec: CODEBUDDY_LAUNCH_SPEC,
    script: (child) => {
      const scripted = child.agent
      prepare?.(child)
      scripted.on(STEER, (frame) => {
        if (!steers) {
          scripted.fail(frame, -32601, '"Method not found": session/steer', { method: STEER })
        } else if (JSON.stringify(frame.params) === '{}') {
          scripted.fail(frame, -32602, 'Invalid params', 'Steer operation requires "sessionId"')
        } else {
          steerFrames.push(frame)
        }
      })
    }
  })
  if (!isAcpReadySession(session)) {
    throw new Error('Session did not open')
  }
  const send = (clientMessageId: string, text: string) =>
    session.turns.dispatch(
      { clientMessageId, prompt: [{ type: 'text', text }], requestedAt: 1 },
      'steer'
    )
  const frames = (method: string) => agent.frames.filter((frame) => frame.method === method)
  return {
    session,
    opened,
    agent,
    steerFrames,
    settled,
    lifecycleEvents,
    send,
    prompts: () => frames('session/prompt'),
    cancels: () => frames('session/cancel')
  }
}

async function steeringCodeBuddy(text = TEXT) {
  const chat = await openCodeBuddy(true)
  chat.send('primary', 'Keep working')
  chat.send('follow-up', text)
  await tick()
  const [steer] = chat.steerFrames
  expect(steer.params).toEqual({
    sessionId: 'agent-1',
    contentBlocks: [{ type: 'text', text }],
    clientUserMessageId: 'follow-up'
  })
  return { ...chat, steer }
}

it.each([
  { steers: false, steering: 'queue' },
  { steers: true, steering: 'inject' }
])(
  'reports $steering, which decides the queue and interruption warning, when session/steer exists: $steers',
  async ({ steers, steering }) => {
    const host = optionRefreshHost({
      provider: 'codebuddy',
      options: {},
      definition: acpStructuredAgentDefinition(CODEBUDDY_LAUNCH_SPEC)
    })
    expect((await host.read()).steering).toBe('queue')
    const { session, opened } = await openCodeBuddy(steers)
    expect(opened.steering ?? 'queue').toBe(steering)
    host.live = await readAcpLiveOptions(session)
    expect((await host.read()).steering).toBe(steering)
  }
)

it('joins the running CodeBuddy turn when session/steer injects the follow-up', async () => {
  const { session, agent, steer, settled, prompts, cancels } = await steeringCodeBuddy()
  agent.reply(steer, { steered: true, ownerRequestId: 'request-1' })
  await tick()
  expect(settled).toContainEqual(
    expect.objectContaining({
      ...FOLLOW_UP,
      answeredInTurn: expect.objectContaining({ via: 'steer' })
    })
  )
  expect(session.turns.running).toBe(true)
  agent.reply(prompts()[0], { stopReason: 'end_turn' })
  await tick()
  expect(prompts()).toHaveLength(1)
  expect(cancels()).toHaveLength(0)
})

it.each(['idle', 'refused', 'error'] as const)(
  'sends the follow-up after the running turn, uncancelled, when session/steer answers %s',
  async (answer) => {
    const { agent, steer, settled, prompts, cancels } = await steeringCodeBuddy('/cost')
    if (answer === 'error') {
      agent.fail(steer, -32602, 'Invalid params', 'No active session found for steer: agent-1')
    } else {
      agent.reply(steer, { steered: false, ...(answer === 'idle' ? { reason: 'idle' } : {}) })
    }
    await tick()
    expect(cancels()).toHaveLength(0)
    expect(prompts()).toHaveLength(1)
    expect(settled).not.toContainEqual(expect.objectContaining(FOLLOW_UP))
    agent.reply(prompts()[0], { stopReason: 'end_turn' })
    await tick()
    expect(prompts()).toHaveLength(2)
    expect(prompts()[1].params).toMatchObject({ prompt: [{ type: 'text', text: '/cost' }] })
    agent.reply(prompts()[1], { stopReason: 'end_turn' })
    await tick()
    expect(settled).toContainEqual(expect.objectContaining(DELIVERED))
    expect(cancels()).toHaveLength(0)
  }
)

it('confirms steering on a kept agent only after its held output is released', async () => {
  const order: string[] = []
  const { session, opened, lifecycleEvents, send, steerFrames, cancels } = await openCodeBuddy(
    true,
    (child) => {
      child.probeSteerSession = async () => {
        order.push('probe')
        return true
      }
      Object.assign(child, {
        kept: {
          agentExited: false,
          openWork: () => [],
          openWorkUntracked: () => false,
          releaseOutput: () => order.push('release')
        }
      })
    }
  )
  await tick()
  expect(order).toEqual(['release', 'probe'])
  expect(opened.steering).toBeUndefined()
  expect(lifecycleEvents).toContainEqual(
    expect.objectContaining({ type: 'options-reported', steering: 'inject' })
  )
  expect((await readAcpLiveOptions(session)).steering).toBe('inject')
  send('primary', 'Keep working')
  send('follow-up', TEXT)
  await tick()
  expect(steerFrames).toHaveLength(1)
  expect(cancels()).toHaveLength(0)
})
