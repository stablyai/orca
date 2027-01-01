import { expect, it } from 'vitest'
import { antigravityListedEfforts } from '../../agent-session/options/catalog-providers/agent-session-option-catalog-antigravity'
import type { AgentSessionModelOption } from '../../agent-session/options/model-catalog/agent-session-model-option'
import { checkAgentLaunchModelPreferences } from '../choices/agent-launch-model-preferences'
import { buildAgentStartupPlan } from './tui-agent-startup'

const listed: AgentSessionModelOption[] = [
  {
    id: 'gemini-4-neon',
    label: 'Gemini 4 Neon',
    isDefault: false,
    efforts: ['low', 'medium', 'high', 'xhigh'].map((value) => ({ value, label: value }))
  }
]

function launch(effort: string, listedEfforts: readonly string[] | undefined) {
  const model = 'gemini-4-neon'
  const check = checkAgentLaunchModelPreferences({
    agent: 'antigravity',
    model,
    effort,
    listedEfforts
  })
  const plan = buildAgentStartupPlan({
    agent: 'antigravity',
    prompt: '',
    allowEmptyPromptLaunch: true,
    cmdOverrides: {},
    platform: 'linux',
    sessionOptions: { model, effort },
    sessionOptionsOverrideAgentArgs: true,
    listedEfforts
  })
  return { refused: 'refusal' in check, command: plan?.launchCommand }
}

// agy starts another model for a pair it lacks, so a level must never pass the check and miss the command.
it('starts exactly the efforts the host lists for a model', () => {
  const efforts = antigravityListedEfforts(listed, 'gemini-4-neon')

  const xhigh = launch('xhigh', efforts)
  expect(xhigh.refused).toBe(false)
  expect(xhigh.command).toContain("'--model' 'gemini-4-neon' '--effort' 'xhigh'")

  expect(launch('max', efforts).refused).toBe(true)
  expect(launch('xhigh', undefined).refused).toBe(true)
  expect(launch('high', undefined).refused).toBe(false)
  expect(
    'refusal' in
      checkAgentLaunchModelPreferences({
        agent: 'antigravity',
        model: 'gemini-4-neon',
        effort: 'high',
        listedEfforts: null
      })
  ).toBe(false)
})

// zcode requires provider/model ids independently of discovery and distinguishes known-empty from unknown effort lists.
it('enforces zcode model id syntax and distinguishes known-empty from unknown effort lists', () => {
  const model = 'account:bigmodel-individual-coding-plan/GLM-5.4'
  for (const bad of ['GLM-5.4', '/GLM-5.4', 'provider/', ' provider/model']) {
    expect('refusal' in checkAgentLaunchModelPreferences({ agent: 'zcode', model: bad })).toBe(true)
  }
  expect(
    'refusal' in
      checkAgentLaunchModelPreferences({ agent: 'zcode', model, effort: 'low', listedEfforts: [] })
  ).toBe(true)
  expect(
    checkAgentLaunchModelPreferences({
      agent: 'zcode',
      model,
      effort: 'low',
      listedEfforts: undefined
    })
  ).toEqual({ preferences: { model, effort: 'low' } })
  expect(
    'refusal' in
      checkAgentLaunchModelPreferences({
        agent: 'zcode',
        model,
        effort: 'medium',
        listedEfforts: undefined
      })
  ).toBe(true)
  expect(
    checkAgentLaunchModelPreferences({
      agent: 'zcode',
      model,
      effort: 'enabled',
      listedEfforts: ['enabled']
    })
  ).toEqual({ preferences: { model, effort: 'enabled' } })
  expect(
    'refusal' in
      checkAgentLaunchModelPreferences({
        agent: 'zcode',
        model,
        effort: 'low',
        listedEfforts: ['enabled']
      })
  ).toBe(true)
})
