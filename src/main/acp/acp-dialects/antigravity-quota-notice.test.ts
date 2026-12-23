import { expect, it } from 'vitest'
import { AcpTimelineTranslator } from '../timeline/acp-timeline-translator'
import { AcpAgentError } from '../transport/acp-errors'
import { acpPromptFailureEnding } from '../turns/acp-prompt-failure'
import { readAgentSessionFailureFact } from '../../../shared/agent-session/failures/agent-session-failure'
import { ANTIGRAVITY_ACP_DIALECT } from './antigravity-dialect'

const AT = Date.UTC(2026, 10, 26, 12, 0, 0)
const HOUR = 3_600_000
const DAY = 24 * HOUR

function translateQuota(
  updates: {
    sessionUpdate?: 'agent_message_chunk' | 'agent_thought_chunk'
    messageId?: string
    text: string
  }[]
) {
  const lane = new AcpTimelineTranslator({
    sessionId: 'root',
    dialect: ANTIGRAVITY_ACP_DIALECT,
    agentName: 'Antigravity'
  })
  lane.openPrompt('prompt-1', 1)
  const events = [
    ...updates.flatMap(({ sessionUpdate = 'agent_message_chunk', messageId, text }, index) =>
      lane.notification(
        'session/update',
        {
          sessionId: 'root',
          update: {
            sessionUpdate,
            ...(messageId === undefined ? {} : { messageId }),
            content: { type: 'text', text }
          }
        },
        AT + index
      )
    ),
    ...lane.promptResult('prompt-1', { stopReason: 'end_turn' }, AT + updates.length + 1)
  ]
  const rows = events.flatMap((event) =>
    event.type === 'item.update' && event.body.kind === 'status' ? [event.body] : []
  )
  const textDeltas = events.flatMap((event) => (event.type === 'text.delta' ? [event.text] : []))
  const turnEnd = events.find((event) => event.type === 'turn.end')
  const fact = readAgentSessionFailureFact(rows[0]?.failure)
  return {
    limit: fact?.kind === 'usageLimitReached' ? (fact.usageLimit ?? {}) : null,
    textDeltas,
    turnEnd
  }
}

function limitOf(text: string, messageId?: string) {
  return translateQuota([{ text, ...(messageId === undefined ? {} : { messageId }) }]).limit
}

it("reads agy's quota notices as usage limits, resetting when they say, and nothing else", () => {
  const individual =
    '⚠ Individual quota reached. Please upgrade your subscription to increase your limits. Resets in'
  expect(limitOf(`\n${individual} 2h30m0s.\n`)).toEqual({ resetsAt: AT + 2.5 * HOUR })
  expect(limitOf(`\n${individual} 4 hours, 5 minutes.\n`)).toEqual({
    resetsAt: AT + 4 * HOUR + 5 * 60_000
  })
  expect(limitOf(`\n${individual} 118h52m39s.\n`, 'step-4')).toEqual({
    resetsAt: AT + 118 * HOUR + 52 * 60_000 + 39_000
  })
  expect(limitOf(`\n${individual} 4d22h52m39s.\n`, 'step-5')).toEqual({
    resetsAt: AT + 4 * DAY + 22 * HOUR + 52 * 60_000 + 39_000
  })
  expect(
    limitOf(
      '\n⚠ 5-hour third-party usage limit reached. Switch to Gemini models or wait for your limit to reset. Resets in 3h.\n',
      'step-6'
    )
  ).toEqual({ resetsAt: AT + 3 * HOUR })
  expect(limitOf('\n⚠ 5-hour usage limit reached. Resets in 2h.\n', 'step-7')).toEqual({
    resetsAt: AT + 2 * HOUR
  })
  expect(limitOf('\n⚠ Third-party quota reached. Resets in 118h52m39s.\n', 'step-8')).toEqual({
    resetsAt: AT + 118 * HOUR + 52 * 60_000 + 39_000
  })
  expect(limitOf('\n⚠ Weekly third-party usage limit reached. Resets in 2d.\n', 'step-9')).toEqual({
    resetsAt: AT + 2 * DAY
  })
  expect(limitOf('\n⚠ Quota limit reached. Resets in 1h.\n', 'step-10')).toEqual({
    resetsAt: AT + HOUR
  })
  expect(
    limitOf(
      '\n⚠ 5-hour usage limit reached. Try again in a few minutes. Resets in 2h.\n',
      'step-11'
    )
  ).toEqual({ resetsAt: AT + 2 * HOUR })
  expect(
    limitOf(
      "\n⚠ Your organization's prepaid balance is insufficient. Contact your administrator to add funds.\n",
      'step-11'
    )
  ).toEqual({})
  expect(limitOf('\n⚠ Your AI credits balance is too low to continue.\n', 'step-12')).toEqual({})
  expect(
    limitOf(
      '\n⚠ Your usage limit has been reached. Contact your administrator to enable overages.\n',
      'step-13'
    )
  ).toEqual({})
  expect(limitOf('\n⚠ You have exhausted your quota on this model.\n')).toEqual({})
  expect(
    limitOf(
      '⚠ agent executor error: generating and executing: Error 429, Message: You exceeded your current quota, please check your plan and billing details. Please retry in 56.5s., Status: RESOURCE_EXHAUSTED, Details: []'
    )
  ).toEqual({ resetsAt: AT + 56_500 })
  // The model's own words, unframed keyed chunks, and other agy notices are not a usage limit.
  expect(limitOf('Individual quota reached. Resets in 2h.')).toBeNull()
  expect(limitOf(`${individual} 2h.`, 'step-4')).toBeNull()
  expect(limitOf('\n⚠ Your third-party quota reached 80%; it resets in 2h.\n')).toBeNull()
  expect(limitOf('⚠ Your app got RESOURCE_EXHAUSTED; retry in 1m.')).toBeNull()
  expect(
    limitOf('⚠ agent executor error: open /tmp/x: disc quota exceeded, Status: INTERNAL')
  ).toBeNull()

  const refused = new AcpAgentError(-32603, 'Internal error', {
    details:
      'Cloud Code Assist API error (429): {"error":{"code":429,"message":"Individual quota reached. Resets in 1h.","status":"RESOURCE_EXHAUSTED"}}'
  })
  const ending = acpPromptFailureEnding(ANTIGRAVITY_ACP_DIALECT, refused, AT)
  expect([ending.stopReason, ending.usageLimit]).toEqual(['rate_limit', { resetsAt: AT + HOUR }])

  const thirdPartyRefused = new AcpAgentError(-32603, 'Internal error', {
    details: 'Third-party quota reached. Resets in 3h.'
  })
  const thirdPartyEnding = acpPromptFailureEnding(ANTIGRAVITY_ACP_DIALECT, thirdPartyRefused, AT)
  expect([thirdPartyEnding.stopReason, thirdPartyEnding.usageLimit]).toEqual([
    'rate_limit',
    { resetsAt: AT + 3 * HOUR }
  ])
})

it('classifies keyed agy 1.5.28 quota steps after a reply step, while keeping same-messageId quotes as text', () => {
  const quotaNotice =
    '\n⚠ Individual quota reached. Please upgrade your subscription to increase your limits. Resets in 118h52m39s.\n'

  // Real agy 1.5.28: PLANNER_RESPONSE uses step-1, ERROR_MESSAGE uses its own fresh step-2.
  const hitAfterReply = translateQuota([
    { sessionUpdate: 'agent_thought_chunk', messageId: 'step-1', text: 'Checking files...' },
    { messageId: 'step-1', text: 'Checking files...' },
    { messageId: 'step-2', text: quotaNotice }
  ])
  expect(hitAfterReply.limit).toEqual({
    resetsAt: AT + 2 + 118 * HOUR + 52 * 60_000 + 39_000
  })
  expect(hitAfterReply.textDeltas).toEqual(['Checking files...', 'Checking files...'])
  expect(hitAfterReply.turnEnd).toMatchObject({ type: 'turn.end', outcome: 'failure' })

  // Model quoting the exact framed notice after its own thought in the same step stays text.
  const quotedAfterThought = translateQuota([
    {
      sessionUpdate: 'agent_thought_chunk',
      messageId: 'step-5',
      text: 'The user asked for the exact quota string.'
    },
    { messageId: 'step-5', text: quotaNotice }
  ])
  expect(quotedAfterThought.limit).toBeNull()
  expect(quotedAfterThought.textDeltas).toEqual([
    'The user asked for the exact quota string.',
    quotaNotice
  ])
  expect(quotedAfterThought.turnEnd).toMatchObject({ type: 'turn.end', outcome: 'success' })

  // A trailing blank chunk or second framed notice under the same messageId belongs to one model stream.
  const sameStepFollowup = translateQuota([
    { messageId: 'step-5', text: quotaNotice },
    { messageId: 'step-5', text: '\n' }
  ])
  expect(sameStepFollowup.limit).toBeNull()
  expect(sameStepFollowup.textDeltas).toEqual([quotaNotice, '\n'])
  expect(sameStepFollowup.turnEnd).toMatchObject({ type: 'turn.end', outcome: 'success' })

  const twoNoticesSameStep = translateQuota([
    { messageId: 'step-5', text: quotaNotice },
    { messageId: 'step-5', text: '\n⚠ Third-party quota reached. Resets in 3h.\n' }
  ])
  expect(twoNoticesSameStep.limit).toBeNull()
  expect(twoNoticesSameStep.textDeltas).toEqual([
    quotaNotice,
    '\n⚠ Third-party quota reached. Resets in 3h.\n'
  ])
  expect(twoNoticesSameStep.turnEnd).toMatchObject({ type: 'turn.end', outcome: 'success' })
})
