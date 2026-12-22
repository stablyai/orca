import { afterEach, expect, it } from 'vitest'
import { acpLaunchSpecFor } from '../launch/acp-launch-registry'
import { tick } from '../process/testing/acp-scripted-agent.test-support'
import { holdsDispatch } from '../session/children/acp-structured-child'
import {
  acquireScriptedAcpRun,
  removeScriptedAcpRunFolders
} from '../session/testing/acp-scripted-run.test-fixture'
import { GROK_ACP_DIALECT } from './grok-dialect'

afterEach(removeScriptedAcpRunFolders)

const sessionId = 'agent-1'
const exhausted = 'Request failed (402): Grok Build usage balance exhausted'
const completion = (agentResult: string) => ({
  sessionId,
  update: {
    sessionUpdate: 'turn_completed',
    prompt_id: 'prompt:m',
    stop_reason: 'error',
    agent_result: agentResult
  }
})

it('classifies balance exhaustion and its reset from the failure notification alone', () => {
  const notice = (text: string) =>
    GROK_ACP_DIALECT.notification?.('_x.ai/session/update', completion(text), 1_800_000_000_000)
  expect(notice(`${exhausted}. Resets in 2h.`)).toMatchObject({
    end: { stopReason: 'rate_limit', usageLimit: { resetsAt: 1_800_007_200_000 } }
  })
  expect(notice('Request failed (402): Payment Required')).toMatchObject({
    end: { stopReason: 'error' }
  })
  expect(notice('Internal error')).toMatchObject({ end: { stopReason: 'error' } })
})

it('settles a worker on the 402 notice while Grok keeps the prompt and billing requests open', async () => {
  const spec = acpLaunchSpecFor('grok')!
  const { session, agent, child, steps } = await acquireScriptedAcpRun({
    toolFree: false,
    spec: {
      ...spec,
      dialect: { ...spec.dialect, subagentStop: undefined, backgroundTaskStop: undefined }
    }
  })
  try {
    session.hasActiveWorkerDispatch = () => true
    agent.on('session/prompt', () => agent.notify('_x.ai/session/update', completion(exhausted)))
    session.turns!.dispatch(
      { clientMessageId: 'm', prompt: [{ type: 'text', text: 'Work' }], requestedAt: 1 },
      'cancel'
    )
    await tick()
    expect(steps.slice(-2)).toMatchObject([
      { resolution: { body: { kind: 'status', failure: { kind: 'usageLimitReached' } } } },
      { kind: 'settlement', resolution: { ending: { end: { outcome: 'failure' } } } }
    ])
    expect(child.closed).toBe(false)
    expect(holdsDispatch(session)).toBe(false)

    // A late reply can supply the missing reset without reporting a second outcome.
    const prompt = agent.frames.find((frame) => frame.method === 'session/prompt')!
    const settled = steps.length
    agent.fail(prompt, -32603, 'Internal error', {
      http_status: 402,
      message: `${exhausted}. Resets in 2h.`
    })
    await tick()
    const failure = { kind: 'usageLimitReached', usageLimit: { resetsAt: expect.any(Number) } }
    expect(steps.slice(settled)).toMatchObject([{ resolution: { body: { failure } } }])
  } finally {
    child.exit()
    agent.close()
  }
})
