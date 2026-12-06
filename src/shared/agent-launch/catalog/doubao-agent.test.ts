import { describe, expect, it } from 'vitest'

import { TUI_AGENT_CONFIG, getTuiAgentLaunchCommand } from './tui-agent-config'
import { ALL_TUI_AGENTS, tuiAgentDisplayName } from './tui-agent-display-names'
import { TUI_AGENT_AUTO_PICK_ORDER, pickTuiAgent } from './tui-agent-selection'
import { KNOWN_TUI_AGENT_DETECTION_COMMANDS } from './tui-agent-detection-commands'

describe('doubao agent wiring', () => {
  it('is a known TUI agent with a bare doubao launch command', () => {
    expect(Object.hasOwn(TUI_AGENT_CONFIG, 'doubao')).toBe(true)
    expect(TUI_AGENT_CONFIG.doubao.detectCmd).toBe('doubao')
    expect(getTuiAgentLaunchCommand(TUI_AGENT_CONFIG.doubao, 'darwin')).toBe('doubao')
    expect(TUI_AGENT_CONFIG.doubao.promptInjectionMode).toBe('stdin-after-start')
  })

  it('has a display name and is part of the exhaustive agent list', () => {
    expect(tuiAgentDisplayName('doubao')).toBe('Doubao Work')
    expect(ALL_TUI_AGENTS).toContain('doubao')
  })

  it('is detected on PATH and picked when nothing else is installed', () => {
    expect(KNOWN_TUI_AGENT_DETECTION_COMMANDS.some((command) => command.id === 'doubao')).toBe(true)
    expect(TUI_AGENT_AUTO_PICK_ORDER).toContain('doubao')
    expect(pickTuiAgent(null, new Set(['doubao']))).toBe('doubao')
  })
})
