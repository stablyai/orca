import { afterEach, describe, expect, it } from 'vitest'
import { HERMES_LAUNCH_SPEC } from '../../hermes/hermes-acp-launch-spec'
import type { AcpLaunchSpec } from '../launch/acp-launch-contract'
import {
  tick,
  type AcpScriptedAgent,
  type FakeFrame
} from '../process/testing/acp-scripted-agent.test-support'
import {
  acquireScriptedAcpRun,
  removeScriptedAcpRunFolders
} from './testing/acp-scripted-run.test-fixture'

afterEach(removeScriptedAcpRunFolders)

const WITHDRAWN = expect.objectContaining({
  kind: 'settlement',
  resolution: expect.objectContaining({ kind: 'request-withdrawn' })
})

function question(toolCallId: string) {
  return {
    sessionId: 'agent-1',
    toolCall: { toolCallId, title: 'Which branch?' },
    options: [
      { optionId: 'choice-0', name: 'main', kind: 'allow_once' },
      { optionId: 'skip', name: 'Skip', kind: 'reject_once' }
    ]
  }
}

/** The agent asks during a prompt, then settles that prompt without ever withdrawing the question. */
async function askThenEndTurn(
  request: string | { method: string; params: unknown },
  spec?: AcpLaunchSpec,
  settle = (agent: AcpScriptedAgent, prompt: FakeFrame) =>
    agent.reply(prompt, { stopReason: 'end_turn' })
) {
  const run = await acquireScriptedAcpRun({ toolFree: false, spec })
  const { session, agent } = run
  let prompt: FakeFrame | undefined
  agent.on('session/prompt', (frame) => {
    prompt = frame
  })
  session.turns!.dispatch(
    { clientMessageId: 'ask-1', prompt: [{ type: 'text', text: 'Pick one' }], requestedAt: 1 },
    'cancel'
  )
  await tick()
  let reply: FakeFrame | undefined
  const { method, params } =
    typeof request === 'string'
      ? { method: 'session/request_permission', params: question(request) }
      : request
  void agent.request(7, method, params).then((frame) => {
    reply = frame
  })
  for (let i = 0; i < 3; i++) {
    await tick()
  }
  expect(session.prompts.size).toBe(1)
  settle(agent, prompt!)
  for (let i = 0; i < 5; i++) {
    await tick()
  }
  return { session, reply: () => reply, steps: run.steps }
}

describe('requests an agent abandons with its turn', () => {
  it("withdraws Hermes' unanswered clarify form when its prompt ends", async () => {
    const { session, reply, steps } = await askThenEndTurn(
      {
        method: 'elicitation/create',
        params: {
          sessionId: 'agent-1',
          mode: 'form',
          message: 'Which branches?',
          requestedSchema: {
            type: 'object',
            properties: {
              answer: { type: 'array', items: { type: 'string', enum: ['main', 'dev'] } }
            },
            required: ['answer']
          }
        }
      },
      HERMES_LAUNCH_SPEC
    )
    expect(session.prompts.size).toBe(0)
    expect(reply()?.result).toEqual({ action: 'cancel' })
    expect(steps).toContainEqual(WITHDRAWN)
  })

  it("withdraws Hermes' unanswered question when its prompt ends", async () => {
    const { session, reply, steps } = await askThenEndTurn('clarify-1', HERMES_LAUNCH_SPEC)
    expect(session.prompts.size).toBe(0)
    expect(reply()?.result).toEqual({ outcome: { outcome: 'cancelled' } })
    expect(steps).toContainEqual(WITHDRAWN)
  })

  it("keeps Hermes' model-switch confirmation, which waits on the person alone", async () => {
    const { session, reply, steps } = await askThenEndTurn('model-confirm-1', HERMES_LAUNCH_SPEC)
    expect(session.prompts.size).toBe(1)
    expect(reply()).toBeUndefined()
    expect(steps).not.toContainEqual(WITHDRAWN)
  })

  it("keeps Hermes' question when its prompt fails, since the agent's turn may still run", async () => {
    const { session, reply, steps } = await askThenEndTurn(
      'clarify-1',
      HERMES_LAUNCH_SPEC,
      (agent, prompt) =>
        agent.fail(prompt, -32603, 'Gateway disconnected; turn outcome is unknown.')
    )
    expect(session.prompts.size).toBe(1)
    expect(reply()).toBeUndefined()
    expect(steps).not.toContainEqual(WITHDRAWN)
  })

  it("keeps another agent's request answerable after its turn ends", async () => {
    const { session, reply, steps } = await askThenEndTurn('call-1')
    expect(session.prompts.size).toBe(1)
    expect(reply()).toBeUndefined()
    expect(steps).not.toContainEqual(WITHDRAWN)
  })
})
