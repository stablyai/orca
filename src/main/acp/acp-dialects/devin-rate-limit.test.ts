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

function limitOf(error: AcpAgentError) {
  const lane = new AcpTimelineTranslator({
    sessionId: 'root',
    dialect: DEVIN_ACP_DIALECT,
    agentName: 'Devin'
  })
  lane.openPrompt('prompt-1', 1)
  const rows = lane
    .promptFailed('prompt-1', error, AT)
    .flatMap((event) =>
      event.type === 'item.update' && event.body.kind === 'status' ? [event.body] : []
    )
  const fact = readAgentSessionFailureFact(rows[0]?.failure)
  return fact?.kind === 'usageLimitReached' ? (fact.usageLimit ?? {}) : null
}

it("reads Devin's free-model rate limit as a usage limit that resets when the message says", () => {
  expect(limitOf(new AcpAgentError(-32010, `${FREE_MODEL('17 minutes')} (at 17:01 UTC).`))).toEqual(
    {
      resetsAt: Date.UTC(2026, 10, 30, 17, 1)
    }
  )
  expect(limitOf(new AcpAgentError(-32010, FREE_MODEL('1 minute')))).toEqual({
    resetsAt: AT + 60_000
  })
  expect(limitOf(new AcpAgentError(-32010, FREE_MODEL('10 seconds')))).toEqual({
    resetsAt: AT + 10_000
  })
  expect(
    limitOf(new AcpAgentError(-32010, `${FREE_MODEL('1 hour 11 minutes')} (at 17:55 UTC).`))
  ).toEqual({ resetsAt: Date.UTC(2026, 10, 30, 17, 55) })
  expect(
    limitOf(
      new AcpAgentError(-32010, `${FREE_MODEL('15 seconds')} (at 16:45 UTC). (trace ID: 6b0bbe29)`)
    )
  ).toEqual({ resetsAt: Date.UTC(2026, 10, 30, 16, 45) })
  expect(limitOf(new AcpAgentError(-32010, `${FREE_MODEL('10 seconds')} (at 99:99 UTC).`))).toEqual(
    {
      resetsAt: AT + 10_000
    }
  )
})

it('reads Devin rate-limit details carried in ACP error data', () => {
  const error = new AcpAgentError(-32010, 'Request failed', {
    details: `${FREE_MODEL('17 minutes')} (at 17:01 UTC).`
  })
  expect(limitOf(error)).toEqual({ resetsAt: Date.UTC(2026, 10, 30, 17, 1) })
})

it('rolls an absolute UTC reset into the next day when it has passed', () => {
  const absoluteOnly = (time: string) =>
    'Reached free model rate limit. Upgrade to Max for higher limits, or switch to a different ' +
    `model. Your limit resets (at ${time} UTC).`
  expect(limitOf(new AcpAgentError(-32010, absoluteOnly('17:01')))).toEqual({
    resetsAt: Date.UTC(2026, 10, 30, 17, 1)
  })
  expect(limitOf(new AcpAgentError(-32010, absoluteOnly('00:01')))).toEqual({
    resetsAt: Date.UTC(2026, 11, 1, 0, 1)
  })
})

it('reads a spent daily or weekly quota as a usage limit with no reset to wait for', () => {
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
  ).toEqual({})
})

it('leaves other failures alone', () => {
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
