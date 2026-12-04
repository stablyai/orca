import { expect, it } from 'vitest'
import { AGENT_HOOK_QUESTION_CHOICES } from '../../shared/agent-hook-listener/configuration/agent-hook-question'
import { COMMAND_SPECS } from '../specs'
import { agentHookQuestionResult, formatAgentHookQuestionResult } from './agent-hook-question'

it('names the exact answer command for every choice, since the commands are not listed in help', () => {
  const result = agentHookQuestionResult(
    {
      ask: true,
      agent: 'claude',
      title: 'Orca works best with hooks',
      body: 'body',
      configPath: '~/.claude/settings.json',
      choices: AGENT_HOOK_QUESTION_CHOICES
    },
    'claude'
  )
  const commands = [
    'orca agent hooks answer --agent claude --choice install',
    'orca agent hooks answer --agent claude --choice install-all',
    'orca agent hooks answer --agent claude --choice not-now',
    'orca agent hooks answer --agent claude --choice dont-ask-again'
  ]
  expect(result.ask && Object.values(result.answerCommands)).toEqual(commands)
  const text = formatAgentHookQuestionResult(result)
  for (const command of commands) {
    expect(text.split('\n')).toContain(`  ${command}`)
  }
  const answer = COMMAND_SPECS.find((spec) => spec.path.join(' ') === 'agent hooks answer')
  expect(answer?.hidden).toBe(true)
  expect(answer?.allowedFlags).toEqual(expect.arrayContaining(['agent', 'choice']))
})
