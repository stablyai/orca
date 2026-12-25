import { afterEach, expect, it } from 'vitest'
import { COPILOT_LAUNCH_SPEC } from '../../copilot/copilot-acp-launch-spec'
import { optionRefreshHost } from '../../native-chat/agent-session-wire/host/testing/structured-agent-session-option-refresh.test-fixture'
import { readAcpLiveOptions } from '../options/acp-live-options'
import { tick } from '../process/testing/acp-scripted-agent.test-support'
import { acpStructuredAgentDefinition } from './acp-structured-agent-definitions'
import { isAcpReadySession } from './children/acp-structured-child'
import {
  acquireScriptedAcpRun,
  removeScriptedAcpRunFolders
} from './testing/acp-scripted-run.test-fixture'

afterEach(removeScriptedAcpRunFolders)

const STEER = '_session/steering'
const TEXT = 'Also check the print layout.'
const FOLLOW_UP = { clientMessageId: 'follow-up' }
const DELIVERED = { ...FOLLOW_UP, providerIdentity: expect.anything() }
const COPILOT_STEERING_META = {
  steering: { supported: true },
  'github.com/copilot': { approveReadOnlyShellCommands: false }
}

async function openCopilot(initializeMeta?: Record<string, unknown>) {
  const { session, opened, agent, settled } = await acquireScriptedAcpRun({
    toolFree: false,
    spec: COPILOT_LAUNCH_SPEC,
    initializeMeta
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
    settled,
    send,
    steers: () => frames(STEER),
    prompts: () => frames('session/prompt'),
    cancels: () => frames('session/cancel')
  }
}

it('injects mid-turn follow-ups via _session/steering and promotes live steering once initialize advertises support', async () => {
  const host = optionRefreshHost({
    provider: 'copilot',
    options: {},
    definition: acpStructuredAgentDefinition(COPILOT_LAUNCH_SPEC)
  })
  // Older Copilot CLIs (1.0.88–1.0.124) lack steering, so stay queue-only until initialize confirms.
  expect((await host.read()).steering).toBe('queue')

  const { session, opened, agent, settled, send, steers, prompts, cancels } =
    await openCopilot(COPILOT_STEERING_META)
  expect(opened.steering).toBe('inject')
  host.live = await readAcpLiveOptions(session)
  expect((await host.read()).steering).toBe('inject')

  send('primary', 'Keep working')
  send('follow-up', TEXT)
  await tick()
  const [steer] = steers()
  expect(steer?.params).toEqual({
    sessionId: 'agent-1',
    prompt: [{ type: 'text', text: TEXT }]
  })
  agent.reply(steer!, { outcome: 'injected' })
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

it('sends the follow-up as the next prompt without cancelling on Copilot promptRequired', async () => {
  const { agent, settled, send, steers, prompts, cancels } =
    await openCopilot(COPILOT_STEERING_META)
  send('primary', 'Keep working')
  send('follow-up', TEXT)
  await tick()
  agent.reply(steers()[0]!, { outcome: 'promptRequired', reason: 'noRunningTurn' })
  await tick()
  expect(prompts()).toHaveLength(1)
  agent.reply(prompts()[0], { stopReason: 'end_turn' })
  await tick()
  expect(prompts()).toHaveLength(2)
  expect(prompts()[1].params).toMatchObject({ prompt: [{ type: 'text', text: TEXT }] })
  agent.reply(prompts()[1], { stopReason: 'end_turn' })
  await tick()
  expect(settled).toContainEqual(expect.objectContaining(DELIVERED))
  expect(cancels()).toHaveLength(0)
})

it('stays queue-only and falls back to cancel-and-resend when initialize omits steering support', async () => {
  const host = optionRefreshHost({
    provider: 'copilot',
    options: {},
    definition: acpStructuredAgentDefinition(COPILOT_LAUNCH_SPEC)
  })
  const { session, opened, agent, settled, send, steers, prompts, cancels } = await openCopilot()
  expect(opened.steering).toBeUndefined()
  host.live = await readAcpLiveOptions(session)
  expect((await host.read()).steering).toBe('queue')

  send('primary', 'Keep working')
  send('follow-up', TEXT)
  await tick()
  expect(steers()).toHaveLength(0)
  expect(cancels()).toHaveLength(1)
  agent.reply(prompts()[0], { stopReason: 'cancelled' })
  await tick()
  expect(prompts()).toHaveLength(2)
  expect(prompts()[1].params).toMatchObject({ prompt: [{ type: 'text', text: TEXT }] })
  agent.reply(prompts()[1], { stopReason: 'end_turn' })
  await tick()
  expect(settled).toContainEqual(expect.objectContaining(DELIVERED))
})
