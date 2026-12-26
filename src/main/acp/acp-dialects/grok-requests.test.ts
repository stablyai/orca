import { afterEach, describe, expect, it, vi } from 'vitest'
import { z } from 'zod'
import { grokRequest } from './grok-requests'
import { acpLaunchSpecFor } from '../../agent-acp/acp-launch-registry'
import { RespondToQuestionParams } from '../../../shared/rpc-contract/structured-agent-session/structured-agent-session-question-params'
import { readAgentSessionFailureFact } from '#shared/agent-session/failures/agent-session-failure'
import { deferred, tick } from '../process/testing/acp-scripted-agent.test-support'
import { isAcpReadySession } from '../session/children/acp-structured-child'
import {
  acquireScriptedAcpRun,
  removeScriptedAcpRunFolders
} from '../session/testing/acp-scripted-run.test-fixture'
import { track } from '../../telemetry/client'
import { telemetryEventSampleRate } from '../../telemetry/event-sampling'
import { nativeChatResetContinueSchema } from '#shared/telemetry/schemas/telemetry-automatic-account-switch-event-schemas'

vi.mock('../../telemetry/client', () => ({ track: vi.fn(() => true) }))

const BALANCE_402 = 'Request failed (402): Grok Build usage balance exhausted'
const OTHER_402 = 'API error (status 402 Payment Required): update payment method'
const GROK_SPEC = acpLaunchSpecFor('grok')!

const StatusStep = z.object({
  kind: z.literal('item'),
  resolution: z.object({
    identity: z.object({ recordId: z.string() }),
    body: z.object({
      kind: z.literal('status'),
      text: z.string(),
      failure: z.unknown().optional()
    })
  })
})

const TurnEndStep = z.object({
  kind: z.literal('settlement'),
  resolution: z.object({
    kind: z.literal('timeline-settlement'),
    ending: z.object({ end: z.object({ outcome: z.string().optional() }) }).optional()
  })
})

afterEach(async () => {
  vi.useRealTimers()
  vi.mocked(track).mockClear()
  await removeScriptedAcpRunFolders()
})

async function openGrokRun() {
  const run = await acquireScriptedAcpRun({
    toolFree: false,
    spec: GROK_SPEC,
    script: (child) => {
      child.agent.on('_x.ai/task/kill', (frame) => child.agent.fail(frame, -32601, 'unsupported'))
      child.agent.on('_x.ai/subagent/cancel', (frame) =>
        child.agent.fail(frame, -32601, 'unsupported')
      )
    }
  })
  if (!isAcpReadySession(run.session)) {
    throw new Error('expected ready Grok session')
  }
  const { session, agent, steps } = run
  const send = async (id: string) => {
    session.turns.dispatch(
      { clientMessageId: id, prompt: [{ type: 'text', text: id }], requestedAt: 1 },
      'steer'
    )
    await tick()
  }
  const failureRows = () =>
    steps.flatMap((step) => {
      const parsed = StatusStep.safeParse(step).data?.resolution
      return parsed && parsed.identity.recordId.includes('turn-failure') ? [parsed] : []
    })
  const turnEnds = () =>
    steps.flatMap((step) => {
      const parsed = TurnEndStep.safeParse(step).data?.resolution
      return parsed?.ending ? [parsed.ending.end] : []
    })
  return { session, agent, send, failureRows, turnEnds }
}

describe('grokRequest multi-question cards', () => {
  it('accepts and replies to a 5-question ask_user_question prompt end-to-end', () => {
    const questions = Array.from({ length: 5 }, (_, index) => ({
      question: `Question ${index + 1}?`,
      multiSelect: false,
      options: [{ label: `Choice A${index + 1}` }, { label: `Choice B${index + 1}` }]
    }))

    const presentation = grokRequest('_x.ai/ask_user_question', {
      sessionId: 'session-1',
      toolCallId: 'call-5q',
      questions
    })
    expect(presentation?.body.kind).toBe('question')
    if (presentation?.body.kind !== 'question') {
      throw new Error('Expected question presentation')
    }
    expect(presentation.body.questions).toHaveLength(5)

    const answers = presentation.body.questions!.map((question) => ({
      questionId: question.id,
      optionIds: [question.options[1]!.id]
    }))
    expect(
      RespondToQuestionParams.safeParse({
        envelope: {
          sessionId: 'session-1',
          clientOperationId: 'op-5q',
          expectedRuntimeFence: 1,
          payloadFingerprint: '0'.repeat(64)
        },
        itemId: 'item-1',
        expectedRevision: 1,
        answers
      }).success
    ).toBe(true)

    expect(presentation.reply({ kind: 'answers', answers })).toEqual({
      outcome: 'accepted',
      answers: {
        'Question 1?': 'Choice B1',
        'Question 2?': 'Choice B2',
        'Question 3?': 'Choice B3',
        'Question 4?': 'Choice B4',
        'Question 5?': 'Choice B5'
      }
    })
  })
})

describe('Grok usage-limit reset recovery', () => {
  it.each(['notice-then-reply', 'reply-then-notice', 'notice-only'] as const)(
    'gives one limit row, one turn end and one reset time on %s',
    async (order) => {
      const { session, agent, send, failureRows, turnEnds } = await openGrokRun()
      const futureIso = new Date(Date.now() + 60 * 60_000).toISOString()
      const futureMs = Date.parse(futureIso)
      const promptFrame = deferred<Parameters<Parameters<typeof agent.on>[1]>[0]>()
      let billingCalls = 0
      agent.on('session/prompt', (frame) => promptFrame.resolve(frame))
      agent.on('_x.ai/billing', (frame) => {
        billingCalls += 1
        agent.reply(frame, {
          config: {
            creditUsagePercent: 100,
            currentPeriod: { type: 'USAGE_PERIOD_TYPE_WEEKLY', end: futureIso }
          }
        })
      })

      await send('p1')
      const frame = await promptFrame.promise
      const sendNotice = () =>
        agent.notify('session/update', {
          sessionId: 'agent-1',
          update: {
            sessionUpdate: 'turn_completed',
            prompt_id: 'prompt:p1',
            stop_reason: 'error',
            agent_result: BALANCE_402
          }
        })
      const sendReply = () => agent.fail(frame, -32603, 'Internal error', { message: BALANCE_402 })

      if (order === 'reply-then-notice') {
        agent.notify('_x.ai/queue/changed', { sessionId: 'agent-1', runningPromptId: 'prompt:p1' })
        await tick()
        sendReply()
        await tick()
        sendNotice()
      } else if (order === 'notice-then-reply') {
        sendNotice()
        await tick()
        sendReply()
      } else {
        sendNotice()
      }

      await session.resetRead?.ready
      await tick()

      expect(billingCalls).toBe(1)
      expect(turnEnds()).toEqual([{ outcome: 'failure' }])
      const latest = failureRows().at(-1)
      expect(latest?.body.text).toBe('Grok hit its weekly limit.')
      expect(readAgentSessionFailureFact(latest?.body.failure)).toMatchObject({
        kind: 'usageLimitReached',
        usageLimit: { window: 'weekly', resetsAt: futureMs }
      })
      expect(session.turns.running).toBe(order === 'notice-only')
      expect(track).not.toHaveBeenCalled()
    }
  )

  it.each([
    ['refused', 'billing_failed', false],
    ['notice-only-refused', 'billing_failed', true],
    ['hung', 'billing_failed', false],
    ['under-100', 'not_full', false],
    ['past-period', 'no_period', false]
  ] as const)(
    'leaves reset unknown with the existing wording and records no_reset when billing is %s',
    async (mode, expectedReason, promptOpen) => {
      const { session, agent, send, failureRows, turnEnds } = await openGrokRun()
      if (mode === 'hung') {
        vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
      }
      const futureIso = new Date(Date.now() + 60 * 60_000).toISOString()
      const pastIso = new Date(Date.now() - 60_000).toISOString()
      agent.on('session/prompt', (frame) => {
        agent.notify('session/update', {
          sessionId: 'agent-1',
          update: {
            sessionUpdate: 'turn_completed',
            prompt_id: 'prompt:p1',
            stop_reason: 'error',
            agent_result: BALANCE_402
          }
        })
        if (!promptOpen) {
          agent.fail(frame, -32603, 'Internal error', { message: BALANCE_402 })
        }
      })
      agent.on('_x.ai/billing', (frame) => {
        if (mode === 'refused' || mode === 'notice-only-refused') {
          agent.fail(frame, -32601, 'Method not found')
        } else if (mode === 'under-100') {
          agent.reply(frame, {
            config: {
              creditUsagePercent: 99,
              currentPeriod: { type: 'USAGE_PERIOD_TYPE_WEEKLY', end: futureIso }
            }
          })
        } else if (mode === 'past-period') {
          agent.reply(frame, {
            config: {
              creditUsagePercent: 100,
              currentPeriod: { type: 'USAGE_PERIOD_TYPE_WEEKLY', end: pastIso }
            }
          })
        }
      })

      await send('p1')
      const wait = session.resetRead?.ready
      if (mode === 'hung') {
        await vi.advanceTimersByTimeAsync(5_000)
      }
      await wait
      await tick()

      expect(turnEnds()).toEqual([{ outcome: 'failure' }])
      const latest = failureRows().at(-1)
      expect(latest?.body.text).toBe('Grok hit its usage limit.')
      expect(readAgentSessionFailureFact(latest?.body.failure)).toMatchObject({
        kind: 'usageLimitReached'
      })
      expect(readAgentSessionFailureFact(latest?.body.failure)?.usageLimit).toBeUndefined()
      const payload = {
        provider: 'grok',
        result: 'no_reset',
        reason: expectedReason,
        prompt_open: promptOpen
      }
      expect(nativeChatResetContinueSchema.safeParse(payload).success).toBe(true)
      expect(track).toHaveBeenCalledWith('native_chat_reset_continue', payload)
      expect(
        telemetryEventSampleRate('native_chat_reset_continue', payload, Date.now(), () => undefined)
      ).toBe(1)
    }
  )

  it('keeps other 402 payment errors and quoted tool or answer text unchanged, and settles resetRead on dispose', async () => {
    const { session, agent, send, failureRows } = await openGrokRun()
    let billingCalls = 0
    agent.on('_x.ai/billing', () => {
      billingCalls += 1
    })

    // 1. Tool output and normal answer quoting the sentence stay normal.
    agent.on('session/prompt', (frame) => {
      agent.notify('session/update', {
        sessionId: 'agent-1',
        _meta: { promptId: 'prompt:p1' },
        update: {
          sessionUpdate: 'tool_call',
          toolCallId: 't1',
          title: 'Read',
          kind: 'read',
          status: 'completed',
          rawOutput: BALANCE_402
        }
      })
      agent.notify('session/update', {
        sessionId: 'agent-1',
        _meta: { promptId: 'prompt:p1' },
        update: {
          sessionUpdate: 'agent_message_chunk',
          messageId: 'm1',
          content: { type: 'text', text: BALANCE_402 }
        }
      })
      agent.notify('session/update', {
        sessionId: 'agent-1',
        update: {
          sessionUpdate: 'turn_completed',
          prompt_id: 'prompt:p1',
          stop_reason: 'end_turn',
          agent_result: BALANCE_402
        }
      })
      agent.reply(frame, { stopReason: 'end_turn' })
    })
    await send('p1')
    expect(billingCalls).toBe(0)
    expect(failureRows()).toEqual([])

    // 2. Other 402 payment wording stays an ordinary error.
    agent.on('session/prompt', (frame) => {
      agent.notify('session/update', {
        sessionId: 'agent-1',
        update: {
          sessionUpdate: 'turn_completed',
          prompt_id: 'prompt:p2',
          stop_reason: 'error',
          agent_result: OTHER_402
        }
      })
      agent.fail(frame, -32603, 'Internal error', { message: OTHER_402 })
    })
    await send('p2')
    expect(billingCalls).toBe(0)
    expect(failureRows().at(-1)?.body.text).toBe(OTHER_402)
    expect(readAgentSessionFailureFact(failureRows().at(-1)?.body.failure)).toBeUndefined()

    // 3. Hung billing read is keyed to its turn and settles immediately on dispose.
    agent.on('session/prompt', (frame) => {
      agent.notify('session/update', {
        sessionId: 'agent-1',
        update: {
          sessionUpdate: 'turn_completed',
          prompt_id: 'prompt:p3',
          stop_reason: 'error',
          agent_result: BALANCE_402
        }
      })
      agent.fail(frame, -32603, 'Internal error', { message: BALANCE_402 })
    })
    await send('p3')
    expect(billingCalls).toBe(1)
    const pending = session.resetRead
    expect(pending?.turnItemId).toBe(session.lane.turnItemId('prompt:p3'))
    expect(pending?.turnItemId).not.toBe(session.lane.turnItemId('prompt:p4'))
    session.lane.dispose()
    await pending?.ready
    expect(session.resetRead).toBeUndefined()
  })
})
