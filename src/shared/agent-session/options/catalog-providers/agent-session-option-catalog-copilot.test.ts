import { describe, expect, it } from 'vitest'
import {
  getExtraAgentArgsPlaceholder,
  mergeExtraAgentArgs,
  parseExtraAgentArgs
} from '../../../agent-launch/startup/automation-extra-agent-args'
import { tokenizeStartupCommand } from '../../../agent-launch/startup/tui-agent-startup-shell'
import { resolveAgentStartupPlanInputs } from '../../../agent-launch/startup/agent-startup-plan-inputs'
import { buildAgentStartupPlan } from '../../../agent-launch/startup/tui-agent-startup'

describe('COPILOT_LAUNCH_OPTION_CATALOG', () => {
  it('never appends a worker tier to another command in the saved Copilot launch', () => {
    const launch = (copilot: string, copilotContext?: 'long_context') =>
      buildAgentStartupPlan({
        ...resolveAgentStartupPlanInputs({
          agent: 'copilot',
          settings: { agentCmdOverrides: { copilot }, agentPermissionDefault: 'own' },
          platform: 'darwin',
          isRemote: false,
          shell: 'posix',
          copilotContext
        }),
        prompt: '',
        allowEmptyPromptLaunch: true
      })?.launchCommand
    expect(launch('copilot; printf done')).toBe('copilot; printf done')
    expect(launch('copilot --no-color', 'long_context')).toBe(
      "copilot --no-color '--context' 'long_context'"
    )
    expect(() => launch('copilot; printf done', 'long_context')).toThrow(/Copilot Command/)
    expect(() => launch('copilot --no-color && printf done', 'long_context')).toThrow(
      /Copilot Command/
    )
  })

  it('overrides only the worker context without splitting a deny rule or changing later launches', () => {
    for (const shell of ['posix', 'powershell', 'cmd'] as const) {
      const launch = (saved: string, copilotContext?: 'default' | 'long_context') => {
        const plan = buildAgentStartupPlan({
          ...resolveAgentStartupPlanInputs({
            agent: 'copilot',
            settings: {
              agentPermissionDefault: 'own',
              agentDefaultArgs: {
                copilot: `--deny-tool "shell(git push)" --context=${saved} -- --context default`
              }
            },
            platform: shell === 'posix' ? 'darwin' : 'win32',
            isRemote: false,
            shell,
            copilotContext
          }),
          prompt: '',
          allowEmptyPromptLaunch: true
        })
        return tokenizeStartupCommand(plan!.launchCommand, shell)
      }
      const expected = (...context: string[]) => ({
        ok: true,
        tokens: [
          'copilot',
          '--deny-tool',
          'shell(git push)',
          ...context,
          '--',
          '--context',
          'default'
        ]
      })
      expect(launch('default', 'long_context')).toMatchObject(expected('--context', 'long_context'))
      expect(launch('long_context', 'default')).toMatchObject(expected('--context', 'default'))
      expect(launch('long_context')).toMatchObject(expected('--context=long_context'))
    }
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
