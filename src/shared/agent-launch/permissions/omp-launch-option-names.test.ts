import { describe, expect, it } from 'vitest'
import { AGENT_LAUNCH_CHOICE_KEYS } from '../choices/agent-launch-choices'
import { reconcileAgentChoiceArgsDetailed } from '../choices/agent-choice-reconciliation'
import { analyzeAgentChoiceWords } from './agent-permission-args'

function editOmpModel(args: string, model: string) {
  return reconcileAgentChoiceArgsDetailed({
    agent: 'omp',
    userArgs: args,
    choices: {},
    mode: 'choice-edit',
    keys: AGENT_LAUNCH_CHOICE_KEYS,
    patch: { model }
  })
}

function editOmpEffort(args: string, effort: string) {
  return reconcileAgentChoiceArgsDetailed({
    agent: 'omp',
    userArgs: args,
    choices: {},
    mode: 'choice-edit',
    keys: AGENT_LAUNCH_CHOICE_KEYS,
    patch: { options: { effort } }
  })
}

function loadOmpChoices(args: string) {
  return reconcileAgentChoiceArgsDetailed({
    agent: 'omp',
    userArgs: args,
    choices: {},
    mode: 'load',
    keys: AGENT_LAUNCH_CHOICE_KEYS
  })
}

describe('OMP launch option boundary', () => {
  it.each([
    ['--preset deep --model openai/gpt-5.2', '--preset deep'],
    ['--no-prewalk --model openai/gpt-5.2', '--no-prewalk'],
    ['--profile work --model openai/gpt-5.2', '--profile work'],
    ['--approval-mode yolo --model openai/gpt-5.2', '--approval-mode yolo'],
    ['--add-dir /work/omp --model openai/gpt-5.2', '--add-dir /work/omp'],
    ['--yolo --model openai/gpt-5.2', '--yolo']
  ])('lifts a saved model past OMP options in %s', (userArgs, kept) => {
    const result = loadOmpChoices(userArgs)
    expect(result.choices.model).toBe('openai/gpt-5.2')
    expect(result.userArgs).toBe(kept)
  })

  it.each([
    ['--preset deep --model openai/gpt-5.2', '--preset deep'],
    ['--mode json --model openai/gpt-5.2', '--mode json'],
    ['--profile work --model openai/gpt-5.2', '--profile work']
  ])('replaces a saved model when the picker picks another in %s', (userArgs, kept) => {
    const result = editOmpModel(userArgs, 'openai/k2')
    expect(result.choices.model).toBe('openai/k2')
    expect(result.userArgs).toBe(kept)
    expect(result.selected.map((entry) => entry.words)).toEqual([['--model', 'openai/gpt-5.2']])
  })

  it.each([
    ['--no-prewalk --thinking high', '--no-prewalk'],
    ['--mode json --thinking high', '--mode json'],
    ['--profile work --thinking high', '--profile work'],
    ['--smol openai/gpt-5-mini --thinking high', '--smol openai/gpt-5-mini']
  ])('lifts a saved thinking level past OMP options in %s', (userArgs, kept) => {
    const result = loadOmpChoices(userArgs)
    expect(result.choices.options).toEqual({ effort: 'high' })
    expect(result.userArgs).toBe(kept)
  })

  it.each([
    ['--no-prewalk --thinking high', '--no-prewalk'],
    ['--mode json --thinking high', '--mode json']
  ])('replaces saved thinking when the picker picks another in %s', (userArgs, kept) => {
    const result = editOmpEffort(userArgs, 'low')
    expect(result.choices.options).toEqual({ effort: 'low' })
    expect(result.userArgs).toBe(kept)
    expect(result.selected.map((entry) => entry.words)).toEqual([['--thinking', 'high']])
  })

  it('reads a value option before a saved model', () => {
    expect(
      analyzeAgentChoiceWords('omp', ['--preset', 'deep', '--model', 'openai/gpt-5.2']).roles
    ).toEqual(['option:--preset', 'value:--preset', 'option:--model', 'value:--model'])
  })

  it('keeps a dash-leading value of an OMP option that refuses one uncertain', () => {
    expect(analyzeAgentChoiceWords('omp', ['--preset', '-x']).roles).toEqual([
      'option:--preset',
      'uncertain'
    ])
  })

  it('lets a required OMP value option consume a dash-leading value', () => {
    expect(analyzeAgentChoiceWords('omp', ['--model', '-x']).roles).toEqual([
      'option:--model',
      'value:--model'
    ])
  })
})
