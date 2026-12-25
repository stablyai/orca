import { expect, it } from 'vitest'
import { antigravityListedEfforts } from '../../agent-session/options/catalog-providers/agent-session-option-catalog-antigravity'
import type { AgentSessionModelOption } from '../../agent-session/options/model-catalog/agent-session-model-option'
import { checkAgentLaunchModelPreferences } from '../choices/agent-launch-model-preferences'
import { toAgentLaunchPreferences } from '../choices/agent-launch-preferences'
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
})

it('defers Antigravity discovered-only efforts to the host while refusing bogus spellings', () => {
  expect(
    checkAgentLaunchModelPreferences({
      agent: 'antigravity',
      model: 'gemini-4-neon',
      effort: 'xhigh',
      deferAntigravityDiscoveredEffort: true
    })
  ).toEqual({ preferences: { model: 'gemini-4-neon', effort: 'xhigh' } })

  expect(
    'refusal' in
      checkAgentLaunchModelPreferences({
        agent: 'antigravity',
        model: 'gemini-4-neon',
        effort: 'turbo',
        deferAntigravityDiscoveredEffort: true
      })
  ).toBe(true)

  expect(
    checkAgentLaunchModelPreferences({
      agent: 'antigravity',
      effort: 'xhigh',
      deferAntigravityDiscoveredEffort: true
    })
  ).toEqual({ refusal: { code: 'invalid_argument', message: '--effort requires --model.' } })
})

it('composes dash-leveled Antigravity models and keeps listedEfforts in preferences', () => {
  const efforts = ['low', 'medium', 'high', 'xhigh']
  expect(
    toAgentLaunchPreferences(
      { model: 'gemini-4-neon-low', effort: 'xhigh' },
      'antigravity',
      efforts
    )
  ).toEqual({
    model: 'gemini-4-neon',
    effort: 'xhigh',
    listedEfforts: efforts
  })
})
