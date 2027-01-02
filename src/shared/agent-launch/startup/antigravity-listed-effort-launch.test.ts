import { expect, it } from 'vitest'
import { antigravityListedEfforts } from '../../agent-session/options/catalog-providers/agent-session-option-catalog-antigravity'
import type { AgentSessionModelOption } from '../../agent-session/options/model-catalog/agent-session-model-option'
import { checkAgentLaunchModelPreferences } from '../choices/agent-launch-model-preferences'
import { resolveAgentSessionOptionLaunch } from '../../agent-session/options/launch/agent-session-option-launch'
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

it('composes Freehand model-only args without a default effort flag', () => {
  expect(resolveAgentSessionOptionLaunch('freehand', { model: 'foo/bar' }).args).toEqual([
    '--model',
    'foo/bar'
  ])
  expect(resolveAgentSessionOptionLaunch('freehand', {}).args).toEqual([])
  expect(
    resolveAgentSessionOptionLaunch('freehand', { model: 'foo/bar', effort: 'low' }).args
  ).toEqual(['--model', 'foo/bar', '--effort', 'low'])
})

it('refuses a Freehand effort launch without a model', () => {
  expect(checkAgentLaunchModelPreferences({ agent: 'freehand', effort: 'low' })).toEqual({
    refusal: { code: 'invalid_argument', message: '--effort requires --model.' }
  })
})

it('accepts supported Freehand efforts and refuses minimal or persistent ones', () => {
  for (const effort of ['minimal', 'persistent']) {
    expect(
      checkAgentLaunchModelPreferences({ agent: 'freehand', model: 'foo/bar', effort })
    ).toMatchObject({ refusal: { code: 'invalid_argument' } })
  }
  expect(
    checkAgentLaunchModelPreferences({ agent: 'freehand', model: 'foo/bar', effort: 'low' })
  ).toEqual({ preferences: { model: 'foo/bar', effort: 'low' } })
})
