import { afterEach, expect, it } from 'vitest'
import { CODEBUDDY_LAUNCH_SPEC } from '../../codebuddy/codebuddy-acp-launch-spec'
import { tick } from '../process/testing/acp-scripted-agent.test-support'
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

async function steeringCodeBuddy() {
  const { session, agent, settled } = await acquireScriptedAcpRun({
    toolFree: false,
    spec: CODEBUDDY_LAUNCH_SPEC
  })
  if (!isAcpReadySession(session)) {
    throw new Error('Session did not open')
  }
  const send = (clientMessageId: string, text: string) =>
    session.turns.dispatch(
      { clientMessageId, prompt: [{ type: 'text', text }], requestedAt: 1 },
      'steer'
    )
  send('primary', 'Keep working')
  send('follow-up', TEXT)
  await tick()
  const frames = (method: string) => agent.frames.filter((frame) => frame.method === method)
  const [steer] = frames(STEER)
  expect(steer.params).toEqual({
    sessionId: 'agent-1',
    contentBlocks: [{ type: 'text', text: TEXT }],
    clientUserMessageId: 'follow-up'
  })
  return {
    session,
    agent,
    steer,
    settled,
    prompts: () => frames('session/prompt'),
    cancels: () => frames('session/cancel')
  }
}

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

it('sends the follow-up as the next prompt when the CodeBuddy turn ends after an idle reply', async () => {
  const { agent, steer, settled, prompts, cancels } = await steeringCodeBuddy()
  agent.reply(steer, { steered: false, reason: 'idle' })
  await tick()
  expect(prompts()).toHaveLength(1)
  expect(settled).not.toContainEqual(expect.objectContaining(FOLLOW_UP))
  agent.reply(prompts()[0], { stopReason: 'end_turn' })
  await tick()
  expect(prompts()).toHaveLength(2)
  expect(prompts()[1].params).toMatchObject({ prompt: [{ type: 'text', text: TEXT }] })
  agent.reply(prompts()[1], { stopReason: 'end_turn' })
  await tick()
  expect(settled).toContainEqual(expect.objectContaining(DELIVERED))
  expect(cancels()).toHaveLength(0)
})

it.each(['refused', 'method-not-found'] as const)(
  'cancels and resends the follow-up once when session/steer is %s',
  async (answer) => {
    const { agent, steer, settled, prompts, cancels } = await steeringCodeBuddy()
    if (answer === 'refused') {
      agent.reply(steer, { steered: false })
    } else {
      agent.fail(steer, -32601, 'Method not found')
    }
    await tick()
    expect(cancels()).toHaveLength(1)
    agent.reply(prompts()[0], { stopReason: 'cancelled' })
    await tick()
    expect(prompts()).toHaveLength(2)
    expect(prompts()[1].params).toMatchObject({ prompt: [{ type: 'text', text: TEXT }] })
    agent.reply(prompts()[1], { stopReason: 'end_turn' })
    await tick()
    expect(settled).toContainEqual(expect.objectContaining(DELIVERED))
  }
)
