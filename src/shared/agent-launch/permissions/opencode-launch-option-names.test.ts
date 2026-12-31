import { describe, expect, it } from 'vitest'
import { AGENT_LAUNCH_CHOICE_KEYS } from '../choices/agent-launch-choices'
import { reconcileAgentChoiceArgsDetailed } from '../choices/agent-choice-reconciliation'
import { analyzeAgentChoiceWords } from './agent-permission-args'

function editOpencodeModel(args: string, model: string) {
  return reconcileAgentChoiceArgsDetailed({
    agent: 'opencode',
    userArgs: args,
    choices: {},
    mode: 'choice-edit',
    keys: AGENT_LAUNCH_CHOICE_KEYS,
    patch: { model }
  })
}

function loadOpencodeChoices(args: string) {
  return reconcileAgentChoiceArgsDetailed({
    agent: 'opencode',
    userArgs: args,
    choices: {},
    mode: 'load',
    keys: AGENT_LAUNCH_CHOICE_KEYS
  })
}

describe('OpenCode launch option boundary', () => {
  it.each([
    ['--continue --model opencode/glm', '--continue'],
    ['--pure --model opencode/glm', '--pure'],
    ['--print-logs --model opencode/glm', '--print-logs'],
    ['--mdns --model opencode/glm', '--mdns'],
    ['--mini --model opencode/glm', '--mini'],
    ['--no-replay --model opencode/glm', '--no-replay'],
    ['--log-level debug --model opencode/glm', '--log-level debug'],
    ['--session abc --model opencode/glm', '--session abc'],
    ['--port 4096 --model opencode/glm', '--port 4096'],
    ['--mdns-domain opencode.local --model opencode/glm', '--mdns-domain opencode.local']
  ])('lifts a saved model past OpenCode options in %s', (userArgs, kept) => {
    const result = loadOpencodeChoices(userArgs)
    expect(result.choices.model).toBe('opencode/glm')
    expect(result.userArgs).toBe(kept)
  })

  it.each([
    ['--continue --model opencode/glm', '--continue'],
    ['--session abc --model opencode/glm', '--session abc'],
    ['--log-level debug --model opencode/glm', '--log-level debug']
  ])('replaces a saved model when the picker picks another in %s', (userArgs, kept) => {
    const result = editOpencodeModel(userArgs, 'opencode/k2')
    expect(result.choices.model).toBe('opencode/k2')
    expect(result.userArgs).toBe(kept)
    expect(result.selected.map((entry) => entry.words)).toEqual([['--model', 'opencode/glm']])
  })

  it('recognizes the documented zero-operand switches before a model', () => {
    expect(
      analyzeAgentChoiceWords('opencode', ['--continue', '--model', 'opencode/glm']).roles
    ).toEqual(['option:--continue', 'option:--model', 'value:--model'])
  })

  it('leaves a dash-leading value of an option that refuses one uncertain', () => {
    expect(analyzeAgentChoiceWords('opencode', ['--model', '-x']).roles).toEqual([
      'option:--model',
      'uncertain'
    ])
  })
})
