import { describe, expect, it } from 'vitest'
import {
  shouldDismissKeyboardAfterTerminalSend,
  type AgentSendKeyboardDismissalTab
} from './agent-send-keyboard-dismissal'

const agentTab: AgentSendKeyboardDismissalTab = {
  type: 'terminal',
  title: 'Claude Code',
  agentStatus: { agentType: 'claude', state: 'working' }
}

// #57720: with a hardware keyboard, iPadOS reports only its shortcut bar (66-81pt on iPadOS 26.5).
describe('shouldDismissKeyboardAfterTerminalSend', () => {
  it('keeps focus when only a hardware keyboard shortcut bar is up', () => {
    expect(shouldDismissKeyboardAfterTerminalSend(agentTab, true, 81)).toBe(false)
    expect(shouldDismissKeyboardAfterTerminalSend(agentTab, true, 0)).toBe(false)
  })

  it('treats the threshold height as a typing keyboard', () => {
    expect(shouldDismissKeyboardAfterTerminalSend(agentTab, true, 120)).toBe(true)
    expect(shouldDismissKeyboardAfterTerminalSend(agentTab, true, 119)).toBe(false)
  })

  it('keeps the dismissal when the keyboard height cannot be measured (pinch-zoomed web)', () => {
    expect(shouldDismissKeyboardAfterTerminalSend(agentTab, true, null)).toBe(true)
  })
})
