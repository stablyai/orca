import { describe, expect, it } from 'vitest'
import { checkAgentLaunchModelPreferences } from '../../../agent-launch/choices/agent-launch-model-preferences'
import {
  agentPermissionArgsForLaunch,
  analyzeAgentChoiceWords
} from '../../../agent-launch/permissions/agent-permission-args'
import {
  getExtraAgentArgsPlaceholder,
  mergeExtraAgentArgs,
  parseExtraAgentArgs
} from '../../../agent-launch/startup/automation-extra-agent-args'
import { tokenizeStartupCommand } from '../../../agent-launch/startup/tui-agent-startup-shell'
import { resolveAgentSessionOptionLaunch } from '../launch/agent-session-option-launch'

describe('COPILOT_LAUNCH_OPTION_CATALOG', () => {
  it('validates worker-start --model and --effort (including none/minimal) and emits CLI flags', () => {
    for (const effort of ['none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max']) {
      expect(
        checkAgentLaunchModelPreferences({
          agent: 'copilot',
          model: 'claude-opus-5.5',
          effort
        })
      ).toEqual({ preferences: { model: 'claude-opus-5.5', effort } })
    }

    const rejected = checkAgentLaunchModelPreferences({
      agent: 'copilot',
      model: 'claude-opus-5.5',
      effort: 'turbo'
    })
    expect('refusal' in rejected && rejected.refusal.code).toBe('invalid_argument')

    const resolved = resolveAgentSessionOptionLaunch(
      'copilot',
      { model: 'claude-opus-5.5', effort: 'xhigh' },
      ['--agent', 'scout'],
      false
    )
    expect(resolved.args).toEqual(['--model', 'claude-opus-5.5', '--reasoning-effort', 'xhigh'])
    expect(resolved.appliedValues).toEqual({ model: 'claude-opus-5.5', effort: 'xhigh' })
  })

  it('recognizes Copilot permission carriers and variadic rules without breaking later flags', () => {
    expect(
      agentPermissionArgsForLaunch(
        'copilot',
        'full-access',
        '--model claude-opus-5.5 --allow-tool=write --deny-tool="shell(git push)"'
      )
    ).toBeNull()
    expect(
      agentPermissionArgsForLaunch('copilot', 'full-access', '--model claude-opus-5.5 --yolo')
    ).toBeNull()
    // Deny-only rules win over --yolo in Copilot CLI, so Full access stays enabled.
    expect(
      agentPermissionArgsForLaunch(
        'copilot',
        'full-access',
        '--deny-tool="shell(git push)" --model claude-opus-5.5'
      )
    ).toBe('--yolo')

    const analysis = analyzeAgentChoiceWords('copilot', [
      '--allow-tool',
      'write',
      'shell(git:*)',
      '--model',
      'gpt-5'
    ])
    expect(analysis.carrier).toBe(true)
    expect(analysis.roles).toEqual([
      'option:--allow-tool',
      'value:--allow-tool',
      'value:--allow-tool',
      'option:--model',
      'value:--model'
    ])
  })

  it('validates and merges Copilot extra-agent-args across shells and produces a valid placeholder', () => {
    const placeholder = getExtraAgentArgsPlaceholder('copilot')
    expect(placeholder).toBe('--model model-id --reasoning-effort high --context default')
    expect(parseExtraAgentArgs({ agent: 'copilot', extraAgentArgs: placeholder }).ok).toBe(true)

    expect(
      parseExtraAgentArgs({
        agent: 'copilot',
        extraAgentArgs: '--model=claude-opus-5.5 --reasoning-effort=minimal --context=long_context'
      })
    ).toEqual({
      ok: true,
      tokens: ['--model=claude-opus-5.5', '--reasoning-effort=minimal', '--context=long_context'],
      kinds: new Set(['model', 'effort', 'repeatable'])
    })

    for (const forbidden of ['--yolo', '--allow-all', '--add-dir /etc', '--context invalid']) {
      expect(
        parseExtraAgentArgs({ agent: 'copilot', extraAgentArgs: forbidden }).ok,
        forbidden
      ).toBe(false)
    }

    for (const shell of ['posix', 'powershell', 'cmd'] as const) {
      const merged = mergeExtraAgentArgs({
        agent: 'copilot',
        defaultArgs: '--model old-model --reasoning-effort low --agent scout',
        extraAgentArgs: '--model claude-opus-5.5 --reasoning-effort high',
        shell
      })
      expect(merged.ok).toBe(true)
      if (merged.ok) {
        const parsed = tokenizeStartupCommand(merged.agentArgs, shell)
        expect(parsed).toMatchObject({
          ok: true,
          tokens: ['--agent', 'scout', '--model', 'claude-opus-5.5', '--reasoning-effort', 'high']
        })
      }
    }
  })
})
