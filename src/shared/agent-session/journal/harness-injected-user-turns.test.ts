import { describe, expect, it } from 'vitest'
import {
  isKnownHarnessDeliveryTurnText,
  isKnownHarnessInjectedUserTurnText
} from './harness-injected-user-turns'

describe('harness-injected-user-turns delivery classification', () => {
  it.each([
    [
      'cross-session tag',
      '<cross-session-message from="worker-1">Build passed</cross-session-message>'
    ],
    ['cross-session prose', 'Another Claude session sent a message:\nBuild passed'],
    ['teammate tag', '<teammate-message teammate_id="reviewer">LGTM</teammate-message>'],
    ['agent-message tag', '<agent-message from="coord">Check CI</agent-message>'],
    ['arrived prose', 'A message arrived from coordinator: ready'],
    ['channel envelope', '<channel source="slack">New thread reply</channel>'],
    ['task-notification tag', '<task-notification><status>completed</status></task-notification>'],
    ['leading whitespace + mixed case', '  \n<Cross-Session-Message>Done</Cross-Session-Message>']
  ])('classifies %s as both injected and a provider delivery', (_label, text) => {
    expect(isKnownHarnessInjectedUserTurnText(text)).toBe(true)
    expect(isKnownHarnessDeliveryTurnText(text)).toBe(true)
  })

  it.each([
    ['system-reminder', '<system-reminder>Internal context</system-reminder>'],
    ['command-name', '<command-name>/compact</command-name>'],
    ['local-command-caveat', '<local-command-caveat>Generated locally</local-command-caveat>'],
    ['bash-input', '<bash-input>ls</bash-input>'],
    ['interrupted', '[Request interrupted by user for tool use]'],
    ['no response requested', 'No response requested.'],
    [
      'compact continuation',
      'This session is being continued from a previous conversation that ran out of context.'
    ]
  ])('keeps harness machinery (%s) injected but not a provider delivery', (_label, text) => {
    expect(isKnownHarnessInjectedUserTurnText(text)).toBe(true)
    expect(isKnownHarnessDeliveryTurnText(text)).toBe(false)
  })

  it.each([
    ['plain user prompt', 'Please summarize the diff'],
    ['bare channel xml', '<channel><title>RSS feed</title></channel>'],
    ['unknown custom tag', '<user_query>What failed?</user_query>']
  ])('leaves real user input (%s) unclassified', (_label, text) => {
    expect(isKnownHarnessInjectedUserTurnText(text)).toBe(false)
    expect(isKnownHarnessDeliveryTurnText(text)).toBe(false)
  })
})
