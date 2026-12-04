import { expect, it } from 'vitest'
import { parseAgentHookQuestionChoice } from './agent-hook-question'

it('installs only on an explicit install answer; anything else is Not now', () => {
  expect(parseAgentHookQuestionChoice('1')).toBe('install')
  expect(parseAgentHookQuestionChoice(' Install-All \n')).toBe('install-all')
  expect(parseAgentHookQuestionChoice('4')).toBe('dont-ask-again')
  for (const input of ['', '\n', 'y', 'yes', '0', '5', '12', '1.0', ' 1 2', 'true']) {
    expect(parseAgentHookQuestionChoice(input)).toBe('not-now')
  }
})
