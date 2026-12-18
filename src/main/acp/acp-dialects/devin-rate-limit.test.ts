import { expect, it } from 'vitest'
import { AcpTimelineTranslator } from '../timeline/acp-timeline-translator'
import { AcpAgentError } from '../transport/acp-errors'
import { acpPromptFailureEnding } from '../turns/acp-prompt-failure'
import { readAgentSessionFailureFact } from '../../../shared/agent-session/failures/agent-session-failure'
import { DEVIN_ACP_DIALECT } from './devin-dialect'

const AT = Date.UTC(2026, 10, 30, 16, 44, 0)

const FREE_MODEL = (wait: string) =>
  'Reached free model rate limit. Upgrade to Max for higher limits, or switch to a different ' +
  `model. Your limit will reset in ${wait}`

function limitOf(error: AcpAgentError, at = AT) {
  const lane = new AcpTimelineTranslator({
    sessionId: 'root',
    dialect: DEVIN_ACP_DIALECT,
    agentName: 'Devin'
  })
  lane.openPrompt('prompt-1', 1)
  const rows = lane
    .promptFailed('prompt-1', error, at)
    .flatMap((event) =>
      event.type === 'item.update' && event.body.kind === 'status' ? [event.body] : []
    )
  const fact = readAgentSessionFailureFact(rows[0]?.failure)
  return fact?.kind === 'usageLimitReached' ? (fact.usageLimit ?? {}) : null
}

it("reads Devin's free-model rate limit as a usage limit with its relative wait", () => {
  expect(limitOf(new AcpAgentError(-32010, `${FREE_MODEL('17 minutes')} (at 17:01 UTC).`))).toEqual(
    { resetsAt: Date.UTC(2026, 10, 30, 17, 1) }
  )
  expect(
    limitOf(new AcpAgentError(-32010, `${FREE_MODEL('1 hour 11 minutes')} (at 17:55 UTC).`))
  ).toEqual({ resetsAt: Date.UTC(2026, 10, 30, 17, 55) })
  expect(limitOf(new AcpAgentError(-32010, FREE_MODEL('1 minute')))).toEqual({
    resetsAt: AT + 60_000
  })
  expect(
    limitOf(new AcpAgentError(-32010, `Try again in a few minutes. ${FREE_MODEL('2h')}`))
  ).toEqual({ resetsAt: AT + 2 * 3_600_000 })
  expect(limitOf(new AcpAgentError(-32010, `${FREE_MODEL('10 seconds')} (at 99:99 UTC).`))).toEqual(
    { resetsAt: AT + 10_000 }
  )
  // Sub-minute reset inside the current UTC minute stays seconds away instead of rolling a day.
  const midMinute = Date.UTC(2026, 10, 30, 16, 44, 30)
  expect(
    limitOf(
      new AcpAgentError(-32010, `${FREE_MODEL('15 seconds')} (at 16:44 UTC). (trace ID: 6b0bbe29)`),
      midMinute
    )
  ).toEqual({ resetsAt: midMinute + 15_000 })
})

it('reads Devin rate-limit details carried in ACP error data', () => {
  const fromDetails = new AcpAgentError(-32010, 'Request failed', {
    details: `${FREE_MODEL('17 minutes')} (at 17:01 UTC).`
  })
  const fromString = new AcpAgentError(-32010, 'Request failed', FREE_MODEL('2 minutes'))
  expect(limitOf(fromDetails)).toEqual({ resetsAt: Date.UTC(2026, 10, 30, 17, 1) })
  expect(limitOf(fromString)).toEqual({ resetsAt: AT + 2 * 60_000 })
})

it('falls back to the end of an absolute UTC minute and rolls past times to tomorrow', () => {
  const absoluteOnly = (time: string) =>
    'Reached free model rate limit. Upgrade to Max for higher limits, or switch to a different ' +
    `model. Your limit resets (at ${time} UTC).`
  expect(limitOf(new AcpAgentError(-32010, absoluteOnly('17:01')))).toEqual({
    resetsAt: Date.UTC(2026, 10, 30, 17, 2)
  })
  // Inside the named UTC minute, the end of that minute is still ahead so it does not add a day.
  expect(
    limitOf(new AcpAgentError(-32010, absoluteOnly('16:44')), Date.UTC(2026, 10, 30, 16, 44, 30))
  ).toEqual({ resetsAt: Date.UTC(2026, 10, 30, 16, 45) })
  expect(limitOf(new AcpAgentError(-32010, absoluteOnly('00:01')))).toEqual({
    resetsAt: Date.UTC(2026, 11, 1, 0, 2)
  })
  // A zero relative wait falls back to the absolute clock rather than returning an unschedulable now.
  expect(limitOf(new AcpAgentError(-32010, `${FREE_MODEL('0 seconds')} (at 17:01 UTC).`))).toEqual({
    resetsAt: Date.UTC(2026, 10, 30, 17, 2)
  })
  // A relative wait exceeding the 31-day cap also falls back to the valid absolute UTC clock.
  expect(limitOf(new AcpAgentError(-32010, `${FREE_MODEL('40 days')} (at 17:01 UTC).`))).toEqual({
    resetsAt: Date.UTC(2026, 10, 30, 17, 2)
  })
  expect(limitOf(new AcpAgentError(-32010, absoluteOnly('99:99')))).toEqual({})
})

it('reads exhausted daily and weekly quotas as usage limits without a reset time', () => {
  expect(
    limitOf(
      new AcpAgentError(
        -32010,
        'Your daily usage quota has been exhausted. Visit https://app.devin.ai/settings/usage to purchase on-demand usage or turn on auto-reload.'
      )
    )
  ).toEqual({})
  expect(
    limitOf(
      new AcpAgentError(
        -32010,
        'Your weekly usage quota has been exhausted. Visit https://app.devin.ai/settings/usage to purchase on-demand usage or turn on auto-reload.'
      )
    )
  ).toEqual({ window: 'weekly' })
})

it('leaves unrelated failures as ordinary errors', () => {
  expect(limitOf(new AcpAgentError(-32010, 'Session not found: snowy-plain'))).toBeNull()
  expect(
    limitOf(new AcpAgentError(-32010, 'I hit a rate limit earlier, but retried and finished.'))
  ).toBeNull()
  const ending = acpPromptFailureEnding(
    DEVIN_ACP_DIALECT,
    new AcpAgentError(-32010, 'Session not found: snowy-plain'),
    AT
  )
  expect(ending.stopReason).toBe('error')
  expect(ending.usageLimit).toBeUndefined()
})
