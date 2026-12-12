import { describe, expect, it } from 'vitest'
import { analyzeAgentChoiceArgs } from '../../../agent-launch/choices/agent-choice-args'
import { checkAgentLaunchModelPreferences } from '../../../agent-launch/choices/agent-launch-model-preferences'
import {
  resolveAgentStartupPlanInputs,
  type AgentStartupSettings
} from '../../../agent-launch/startup/agent-startup-plan-inputs'
import {
  getExtraAgentArgsPlaceholder,
  mergeExtraAgentArgs,
  parseExtraAgentArgs
} from '../../../agent-launch/startup/automation-extra-agent-args'
import {
  resolveAgentLaunchCommand,
  terminalSessionOptionInputs
} from '../../../agent-launch/startup/tui-agent-launch-command'
import { findOptionOccurrence } from '../../../cli/command-option-occurrence'
import { getCommitMessageAgentSpec } from '../../../source-control/ai/generation/commit-message-agent-spec'
import { planCommitMessageGeneration } from '../../../source-control/ai/generation/commit-message-plan'
import { removeSourceControlAiArgumentFlag } from '../../../source-control/ai/recipes/source-control-ai-argument-flags'

const LAUNCH = {
  agent: 'antigravity',
  cmdOverrides: {},
  platform: 'win32',
  shell: 'posix'
} as const
const SETTINGS = { model: 'claude-sonnet-4-6', effort: 'high' }

function command(
  agentArgs: string,
  sessionOptions: Record<string, string>,
  sessionOptionsOverrideAgentArgs: boolean
): string {
  const resolved = resolveAgentLaunchCommand({
    ...LAUNCH,
    agentArgs,
    sessionOptions,
    sessionOptionsOverrideAgentArgs
  })
  expect(resolved.ok).toBe(true)
  return resolved.ok ? resolved.command : ''
}

describe('Antigravity Go flags accept one dash like two', () => {
  it('yields a Settings model to an Arguments pin in either spelling (#57280)', () => {
    expect(command('--model gemini-3-pro', SETTINGS, false)).toBe("agy '--model' 'gemini-3-pro'")
    expect(command('-model gemini-3-pro', SETTINGS, false)).toBe("agy '-model' 'gemini-3-pro'")
    expect(command('-model=gemini-3-pro', SETTINGS, false)).toBe("agy '-model=gemini-3-pro'")
    expect(command('-effort low', SETTINGS, false)).toBe(
      "agy '--model' 'claude-sonnet-4-6' '-effort' 'low'"
    )
    expect(command('-effort=low', SETTINGS, false)).toBe(
      "agy '--model' 'claude-sonnet-4-6' '-effort=low'"
    )
    // Unrelated flags sharing a prefix must not masquerade as -model.
    expect(command('-models foo', SETTINGS, false)).toBe(
      "agy '--model' 'claude-sonnet-4-6' '--effort' 'high' '-models' 'foo'"
    )
  })

  it('removes the same pin when session options override agent arguments', () => {
    const replaced = "agy '--model' 'claude-sonnet-4-6' '--effort' 'high'"
    expect(command('--model gemini-3-pro --effort low', SETTINGS, true)).toBe(replaced)
    expect(command('-model gemini-3-pro -effort low', SETTINGS, true)).toBe(replaced)
    expect(command('-model=gemini-3-pro -effort=low', SETTINGS, true)).toBe(replaced)
  })

  it('never prefix-matches multi-letter Go flags while preserving packed short flags', () => {
    expect(findOptionOccurrence(['-model', 'gemini-3-pro'], ['-mode', '--mode'], true)).toBeNull()
    expect(findOptionOccurrence(['-models', 'foo'], ['--model', '-model'], true)).toBeNull()
    expect(findOptionOccurrence(['-mfoo'], ['-m', '--model'], true)).toEqual({
      index: 0,
      consumed: 1,
      value: 'foo'
    })
  })

  it('allows single-dash -model and -effort in automation extra args without widening the allowlist', () => {
    expect(getExtraAgentArgsPlaceholder('antigravity')).toBe('--model model-id --effort high')
    expect(
      parseExtraAgentArgs({
        agent: 'antigravity',
        extraAgentArgs: '-model=gemini-3-pro -effort low'
      })
    ).toEqual({
      ok: true,
      tokens: ['-model=gemini-3-pro', '-effort', 'low'],
      kinds: new Set(['model', 'effort'])
    })
    expect(
      parseExtraAgentArgs({ agent: 'antigravity', extraAgentArgs: '-model a --model b' })
    ).toMatchObject({ ok: false, errorCode: 'modelRepeated' })
    expect(
      parseExtraAgentArgs({ agent: 'antigravity', extraAgentArgs: '-models foo' })
    ).toMatchObject({
      ok: false,
      errorCode: 'optionNotAllowed',
      errorParams: { option: '-models', agent: 'Antigravity', allowed: '--model, --effort' }
    })
    expect(
      mergeExtraAgentArgs({
        agent: 'antigravity',
        defaultArgs: '-model old -effort low',
        extraAgentArgs: '--model new -effort=high',
        shell: 'posix'
      })
    ).toEqual({ ok: true, agentArgs: "'--model' 'new' '-effort=high'" })
    const inputs = terminalSessionOptionInputs({
      agent: 'antigravity',
      settings: { agentLaunchChoices: { antigravity: { model: 'claude-sonnet-4-6' } } },
      sessionOptions: undefined,
      agentArgs: '-model=gemini-3-pro',
      shell: 'posix'
    })
    expect(inputs.sessionOptions).toBeUndefined()
  })

  it('lifts single-dash Go = flags and deduplicates them in source-control generation', () => {
    expect(
      analyzeAgentChoiceArgs('antigravity', '-model=gemini-3-pro -effort=low').occurrences
    ).toMatchObject([
      { key: 'model', value: 'gemini-3-pro', lift: true, owned: true, source: true },
      { key: 'effort', value: 'low', lift: true, owned: true, source: true }
    ])
    const planned = planCommitMessageGeneration(
      {
        agentId: 'antigravity',
        model: 'claude-sonnet-4-6',
        thinkingLevel: 'high',
        agentArgs: '-model gemini-3-pro -effort=low'
      },
      'commit msg'
    )
    expect(planned.ok).toBe(true)
    if (planned.ok) {
      expect(planned.plan.args).toEqual([
        '--print=',
        '--input-format=stream-json',
        '--output-format=stream-json',
        '--sandbox',
        '-model',
        'gemini-3-pro',
        '-effort=low'
      ])
    }
    const spec = getCommitMessageAgentSpec('antigravity')!
    expect(
      removeSourceControlAiArgumentFlag('-model gemini-3-pro -effort=low', spec, 'model')
    ).toEqual({
      agentArgs: '-effort=low',
      unrecognized: false
    })
    expect(
      removeSourceControlAiArgumentFlag('-model gemini-3-pro -effort=low', spec, 'effort')
    ).toEqual({
      agentArgs: '-model gemini-3-pro',
      unrecognized: false
    })
  })
})

function terminalLaunch(
  settings: AgentStartupSettings,
  sessionOptions?: Record<string, string>,
  extraAgentArgs?: string
): string {
  const resolved = resolveAgentLaunchCommand({
    ...resolveAgentStartupPlanInputs({
      agent: 'antigravity',
      settings: { agentDefaultArgs: { antigravity: '' }, ...settings },
      platform: 'linux',
      isRemote: false,
      shell: 'posix',
      sessionOptions,
      extraAgentArgs
    }),
    shell: 'posix'
  })
  expect(resolved.ok).toBe(true)
  return resolved.ok ? resolved.command : ''
}

describe('Antigravity launch effort (#45701)', () => {
  it('launches at xhigh and still refuses an unknown level', () => {
    const check = (effort: string) =>
      checkAgentLaunchModelPreferences({ agent: 'antigravity', model: 'gemini-4-neon', effort })
    expect(check('xhigh')).toEqual({ preferences: { model: 'gemini-4-neon', effort: 'xhigh' } })
    expect(check('bogus')).toMatchObject({ refusal: { code: 'invalid_argument' } })
    expect(terminalLaunch({}, { model: 'gemini-4-neon', effort: 'xhigh' })).toBe(
      "agy '--model' 'gemini-4-neon' '--effort' 'xhigh'"
    )
  })

  it('runs a requested leveled model at its own level over a saved effort', () => {
    const requested = { model: 'gemini-4-neon-xhigh' }
    const savedChoice = { model: 'gemini-4-neon-xhigh', options: { effort: 'high' } }
    expect(terminalLaunch({ agentLaunchChoices: { antigravity: savedChoice } }, requested)).toBe(
      "agy '--model' 'gemini-4-neon-xhigh'"
    )
    expect(terminalLaunch({ agentDefaultArgs: { antigravity: '--effort high' } }, requested)).toBe(
      "agy '--model' 'gemini-4-neon-xhigh'"
    )
  })

  it('lets an effort named for this launch replace the level in the model id (#39556)', () => {
    expect(terminalLaunch({}, { model: 'gemini-4-neon-xhigh', effort: 'low' })).toBe(
      "agy '--model' 'gemini-4-neon' '--effort' 'low'"
    )
    const saved = { agentLaunchChoices: { antigravity: { model: 'gemini-4-neon-xhigh' } } }
    expect(terminalLaunch(saved, undefined, '--effort low')).toBe(
      "agy '--effort' 'low' '--model' 'gemini-4-neon'"
    )
  })
})
