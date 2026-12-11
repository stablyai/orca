import { describe, expect, it } from 'vitest'
import { startupNeedsWindowSpawn } from '@/store/terminals/tabs/creation/window-tab-start-request'
import type { TerminalCommandQuickCommand } from '../../../../../shared/terminal/quick-commands/terminal-quick-command-types'
import { buildQuickCommandNewTabStartup } from './quick-command-new-tab-startup'

function command(overrides: Partial<TerminalCommandQuickCommand>): TerminalCommandQuickCommand {
  return {
    id: 'qc-1',
    label: 'Test',
    command: 'echo hello',
    appendEnter: true,
    ...overrides
  }
}

describe('buildQuickCommandNewTabStartup', () => {
  it('runs at startup when Append Enter is on', () => {
    const startup = buildQuickCommandNewTabStartup(command({ appendEnter: true }))
    expect(startup).toEqual({
      command: 'echo hello'
    })
    expect(startupNeedsWindowSpawn(startup)).toBe(false)
  })

  it('pastes editable without submitting when Append Enter is off', () => {
    const startup = buildQuickCommandNewTabStartup(command({ appendEnter: false }))
    expect(startup).toEqual({
      command: 'echo hello',
      delivery: 'terminal-paste',
      appendEnter: false
    })
    expect(startupNeedsWindowSpawn(startup)).toBe(true)
  })

  it('flattens multiline commands before either delivery path', () => {
    const multiline = command({ command: 'echo one\r\necho two', appendEnter: false })

    expect(buildQuickCommandNewTabStartup(multiline).command).toBe('echo one; echo two')
  })
})
