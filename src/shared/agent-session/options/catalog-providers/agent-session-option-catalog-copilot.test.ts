import { describe, expect, it } from 'vitest'
import {
  getExtraAgentArgsPlaceholder,
  mergeExtraAgentArgs,
  parseExtraAgentArgs
} from '../../../agent-launch/startup/automation-extra-agent-args'
import { tokenizeStartupCommand } from '../../../agent-launch/startup/tui-agent-startup-shell'

describe('COPILOT_LAUNCH_OPTION_CATALOG', () => {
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
