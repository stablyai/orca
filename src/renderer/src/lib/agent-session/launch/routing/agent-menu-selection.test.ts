import { describe, expect, it } from 'vitest'
import { resolveAgentMenuSelection } from './agent-menu-selection'

const base = {
  agent: 'claude' as const,
  executionHostId: 'local' as const,
  inventoryReady: true,
  answer: 'yes' as const,
  chatPending: false,
  plain: false
}

describe('resolveAgentMenuSelection with an agent copy', () => {
  // The base agent opens in Chat; one copy saves CLI, the other saves Chat.
  const settings = {
    agentDefaultSurface: 'chat' as const,
    agentCopies: [
      { id: 'claude.cli', name: 'CLI copy', agent: 'claude' as const, chat: false },
      { id: 'claude.chat', name: 'Chat copy', agent: 'claude' as const, chat: true }
    ]
  }

  it('starts a copy on its own saved surface', () => {
    expect(resolveAgentMenuSelection({ ...base, settings }).choice?.route).toBe(
      'structured-native-chat'
    )
    expect(resolveAgentMenuSelection({ ...base, settings, copyId: 'claude.cli' }).choice).toEqual({
      agent: 'claude',
      route: 'terminal-tui',
      executionHostId: 'local'
    })
    const cliBase = { ...settings, agentDefaultSurface: 'terminal' as const }
    expect(
      resolveAgentMenuSelection({ ...base, settings: cliBase, copyId: 'claude.chat' }).choice?.route
    ).toBe('structured-native-chat')
  })

  it('lets a surface the user picked win over the copy', () => {
    expect(
      resolveAgentMenuSelection({ ...base, settings, copyId: 'claude.cli', surface: 'chat' }).choice
        ?.route
    ).toBe('structured-native-chat')
  })

  it('reads the base agent when the copy is not on this host', () => {
    expect(
      resolveAgentMenuSelection({ ...base, settings, copyId: 'claude.gone' }).choice?.route
    ).toBe('structured-native-chat')
  })
})
