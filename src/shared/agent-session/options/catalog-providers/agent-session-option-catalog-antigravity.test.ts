import { describe, expect, it } from 'vitest'
import { analyzeAgentChoiceArgs } from '../../../agent-launch/choices/agent-choice-args'
import type { TuiAgent } from '../../../agent-launch/catalog/tui-agent'
import {
  resolveAgentStartupPlanInputs,
  type AgentStartupSettings
} from '../../../agent-launch/startup/agent-startup-plan-inputs'
import { checkAgentLaunchModelPreferences } from '../../../agent-launch/choices/agent-launch-model-preferences'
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
import { composeAntigravityLaunchModel } from './agent-session-option-catalog-antigravity'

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
  agent: TuiAgent,
  settings: AgentStartupSettings,
  sessionOptions?: Record<string, string>,
  launch: {
    agentArgs?: string
    extraAgentArgs?: string
    sessionOptionsYieldToAgentArgs?: boolean
  } = {}
): string {
  const resolved = resolveAgentLaunchCommand({
    ...resolveAgentStartupPlanInputs({
      agent,
      settings: { agentDefaultArgs: { [agent]: '' }, ...settings },
      platform: 'linux',
      isRemote: false,
      shell: 'posix',
      sessionOptions,
      ...launch
    }),
    shell: 'posix'
  })
  expect(resolved.ok).toBe(true)
  return resolved.ok ? resolved.command : ''
}

describe('a requested leveled Antigravity model id keeps its own level (#66043)', () => {
  const leveled = { model: 'gemini-4-neon-xhigh' }

  it('ignores a saved effort for the same model in a terminal launch', () => {
    const saved = {
      agentLaunchChoices: { antigravity: { ...leveled, options: { effort: 'high' } } }
    }
    expect(terminalLaunch('antigravity', saved, leveled)).toBe(
      "agy '--model' 'gemini-4-neon-xhigh'"
    )
  })

  it('still runs the saved effort when the launch requests no model', () => {
    const saved = {
      agentLaunchChoices: { antigravity: { ...leveled, options: { effort: 'high' } } }
    }
    expect(terminalLaunch('antigravity', saved)).toBe(
      "agy '--model' 'gemini-4-neon' '--effort' 'high'"
    )
  })

  it('lets an effort named for this launch replace the level in the model id (#39556)', () => {
    const saved = {
      agentLaunchChoices: { antigravity: { ...leveled, options: { effort: 'high' } } }
    }
    const launched = "agy '--model' 'gemini-4-neon' '--effort' 'low'"
    expect(terminalLaunch('antigravity', {}, { ...leveled, effort: 'low' })).toBe(launched)
    expect(terminalLaunch('antigravity', saved, { ...leveled, effort: 'low' })).toBe(launched)
  })

  it('drops a saved default --effort argument for the requested level', () => {
    expect(
      terminalLaunch('antigravity', { agentDefaultArgs: { antigravity: '--effort high' } }, leveled)
    ).toBe("agy '--model' 'gemini-4-neon-xhigh'")
  })

  it('still runs a saved default --effort argument when the launch requests no model', () => {
    const saved = {
      agentLaunchChoices: { antigravity: leveled },
      agentDefaultArgs: { antigravity: '--effort high' }
    }
    expect(terminalLaunch('antigravity', saved)).toBe(
      "agy '--effort' 'high' '--model' 'gemini-4-neon'"
    )
  })

  it('keeps saved default args that a yielding launch lets win', () => {
    const yielding = (defaults: string) =>
      terminalLaunch('antigravity', { agentDefaultArgs: { antigravity: defaults } }, leveled, {
        sessionOptionsYieldToAgentArgs: true
      })
    expect(yielding('--model foo --effort high')).toBe("agy '--model' 'foo' '--effort' 'high'")
    expect(yielding('--effort high')).toBe("agy '--effort' 'high' '--model' 'gemini-4-neon'")
  })

  it('lets a raw --effort pin on this launch relevel the requested model id', () => {
    expect(terminalLaunch('antigravity', {}, leveled, { agentArgs: '-effort=low' })).toBe(
      "agy '-effort=low' '--model' 'gemini-4-neon'"
    )
    expect(terminalLaunch('antigravity', {}, leveled, { extraAgentArgs: '--effort low' })).toBe(
      "agy '--effort' 'low' '--model' 'gemini-4-neon'"
    )
  })

  it("keeps a gateway's :<level> id beside a saved effort, which never relevels it", () => {
    const gateway = { model: 'gateway-model:xhigh' }
    const saved = {
      agentLaunchChoices: { antigravity: { ...gateway, options: { effort: 'low' } } }
    }
    expect(terminalLaunch('antigravity', saved, gateway)).toBe(
      "agy '--model' 'gateway-model:xhigh' '--effort' 'low'"
    )
  })

  it("keeps carrying another agent's saved effort for an unchanged model", () => {
    const saved = {
      agentLaunchChoices: { codex: { model: 'gpt-5-high', options: { effort: 'low' } } }
    }
    expect(terminalLaunch('codex', saved, { model: 'gpt-5-high' })).toBe(
      terminalLaunch('codex', saved)
    )
  })
})

it('accepts xhigh and max effort for Antigravity launch preferences', () => {
  expect(
    checkAgentLaunchModelPreferences({
      agent: 'antigravity',
      model: 'gemini-4-neon',
      effort: 'xhigh'
    })
  ).toEqual({
    preferences: { model: 'gemini-4-neon', effort: 'xhigh' }
  })

  expect(
    checkAgentLaunchModelPreferences({
      agent: 'antigravity',
      model: 'gemini-4-hydrogen',
      effort: 'max'
    })
  ).toEqual({
    preferences: { model: 'gemini-4-hydrogen', effort: 'max' }
  })
})

it('rejects unsupported effort values on Antigravity launch preferences', () => {
  expect(
    checkAgentLaunchModelPreferences({
      agent: 'antigravity',
      model: 'gemini-4-neon',
      effort: 'bogus'
    })
  ).toEqual({
    refusal: {
      code: 'invalid_argument',
      message: 'Agent antigravity model gemini-4-neon does not support effort bogus.'
    }
  })
})

it('strips conflicting leveled suffix when composing Antigravity launch model', () => {
  expect(composeAntigravityLaunchModel('gemini-4-neon-high', 'xhigh')).toBe('gemini-4-neon')
  expect(composeAntigravityLaunchModel('gemini-4-neon-xhigh', 'xhigh')).toBe('gemini-4-neon-xhigh')
  expect(composeAntigravityLaunchModel('gemini-4-neon', 'xhigh')).toBe('gemini-4-neon')
})
