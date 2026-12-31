import { describe, expect, it } from 'vitest'
import { AGENT_LAUNCH_CHOICE_KEYS } from '../choices/agent-launch-choices'
import { reconcileAgentChoiceArgsDetailed } from '../choices/agent-choice-reconciliation'
import { analyzeAgentChoiceWords } from './agent-permission-args'

function editPiEffort(args: string, effort: string) {
  return reconcileAgentChoiceArgsDetailed({
    agent: 'pi',
    userArgs: args,
    choices: {},
    mode: 'choice-edit',
    keys: AGENT_LAUNCH_CHOICE_KEYS,
    patch: { options: { effort } }
  })
}

function loadPiChoices(args: string) {
  return reconcileAgentChoiceArgsDetailed({
    agent: 'pi',
    userArgs: args,
    choices: {},
    mode: 'load',
    keys: AGENT_LAUNCH_CHOICE_KEYS
  })
}

describe('Pi launch option boundary', () => {
  it.each([
    ['--no-mcp --thinking high', '--no-mcp'],
    ['--no-context-files --thinking high', '--no-context-files'],
    ['--approve --thinking high', '--approve'],
    ['-ne --thinking high', '-ne'],
    ['--verbose --thinking high', '--verbose'],
    ['--list-models claude --thinking high', '--list-models claude'],
    ['--mode json --thinking high', '--mode json'],
    ['--use-theme dark --thinking high', '--use-theme dark'],
    ['--tui-mode regular --thinking high', '--tui-mode regular'],
    ['--agent-dir /work/pi --thinking high', '--agent-dir /work/pi']
  ])('lifts saved effort past Pi options in %s', (userArgs, kept) => {
    const result = loadPiChoices(userArgs)
    expect(result.choices.options).toEqual({ effort: 'high' })
    expect(result.userArgs).toBe(kept)
  })

  it.each([
    ['--no-mcp --thinking high', '--no-mcp'],
    ['--agent-dir /work/pi --thinking high', '--agent-dir /work/pi'],
    ['--mode json --thinking high', '--mode json']
  ])('replaces saved effort when the picker picks another in %s', (userArgs, kept) => {
    const result = editPiEffort(userArgs, 'low')
    expect(result.choices.options).toEqual({ effort: 'low' })
    expect(result.userArgs).toBe(kept)
    expect(result.selected.map((entry) => entry.words)).toEqual([['--thinking', 'high']])
  })

  it('keeps a dash-leading value of a Pi value option as its value', () => {
    expect(
      analyzeAgentChoiceWords('pi', ['--agent-dir', '-work', '--thinking', 'high']).roles
    ).toEqual(['option:--agent-dir', 'value:--agent-dir', 'option:--thinking', 'value:--thinking'])
  })

  it('leaves a dash-leading value of an option that refuses one uncertain', () => {
    expect(analyzeAgentChoiceWords('pi', ['--mode', '-x']).roles).toEqual([
      'option:--mode',
      'uncertain'
    ])
  })
})
