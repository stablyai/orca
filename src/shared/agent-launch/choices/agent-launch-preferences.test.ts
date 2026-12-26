import { describe, expect, it } from 'vitest'
import { toTerminalSessionOptionValues } from './agent-launch-preferences'

describe('toTerminalSessionOptionValues', () => {
  it('preserves an agent copy alongside the selected terminal model', () => {
    expect(
      toTerminalSessionOptionValues(
        { agentCopy: 'codex.work', model: 'gpt-5.2', agentId: 'codex' },
        'codex'
      )
    ).toEqual({ agentCopy: 'codex.work', model: 'gpt-5.2' })
  })

  it('never lets a mode alias escalate access when permissionMode is unsupported or invalid', () => {
    expect(
      toTerminalSessionOptionValues(
        { permissionMode: 'accept-edits', mode: 'full-access' },
        'codex'
      )
    ).toBeUndefined()

    expect(
      toTerminalSessionOptionValues({ permissionMode: 123, mode: 'full-access' }, 'claude')
    ).toBeUndefined()

    expect(
      toTerminalSessionOptionValues(
        { mode: 'full-access', fastMode: 'true', agentId: 'claude' },
        'claude'
      )
    ).toEqual({ fastMode: 'true', permissionMode: 'full-access' })
  })

  it('keeps a saved Ask the terminal has no flag for, so Settings cannot widen it', () => {
    expect(toTerminalSessionOptionValues({ permissionMode: 'ask' }, 'copilot')).toEqual({
      permissionMode: 'ask'
    })
    // No flag means asking, which is stricter than a saved Auto.
    expect(toTerminalSessionOptionValues({ permissionMode: 'auto' }, 'copilot')).toBeUndefined()
    // OpenCode refuses a launch that carries an option it does not know.
    expect(toTerminalSessionOptionValues({ permissionMode: 'ask' }, 'opencode')).toBeUndefined()
  })
})
