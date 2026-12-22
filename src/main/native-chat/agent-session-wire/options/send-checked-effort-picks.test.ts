import { expect, it } from 'vitest'
import { withoutSendCheckedEffortPicks } from './send-checked-effort-picks'

it('keeps an OpenCode 2 effort pick eligible for bot persistence', () => {
  const pick = {
    modelId: 'opencode-go/deepseek-v4.1-flash',
    optionId: 'effort',
    value: 'high'
  }
  const mutation = withoutSendCheckedEffortPicks({
    type: 'apply-picks',
    agent: 'opencode2',
    sessionId: 'bot-session',
    picks: [pick]
  })

  expect(mutation).toMatchObject({ picks: [pick] })
})
