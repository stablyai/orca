import { expect, it } from 'vitest'
import { normalizeNotificationSettings } from './onboarding-normalization'

it.each([
  [{ agentTaskComplete: false }, { botTaskComplete: false, botNeedsInput: false }],
  [
    { agentTaskComplete: false, agentNeedsInput: true },
    { botTaskComplete: false, botNeedsInput: true }
  ],
  [
    {
      agentTaskComplete: false,
      agentNeedsInput: false,
      botTaskComplete: true,
      botNeedsInput: true
    },
    { agentTaskComplete: false, agentNeedsInput: false, botTaskComplete: true, botNeedsInput: true }
  ]
])('keeps bot alerts as saved settings %j had them', (saved, expected) => {
  expect(normalizeNotificationSettings(saved)).toMatchObject(expected)
})
