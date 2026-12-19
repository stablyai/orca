import { expect, it } from 'vitest'
import { resolveAgentMenuSelection } from './agent-menu-selection'

it('routes a chat-only DSH to structured chat only when chat is preferred, never to its missing CLI', () => {
  const input = {
    agent: 'dsh' as const,
    settings: { agentDefaultSurface: 'terminal' as const },
    executionHostId: undefined,
    inventoryReady: true,
    cliMissing: true,
    answer: 'yes' as const,
    chatPending: false,
    plain: false
  }
  expect(resolveAgentMenuSelection({ ...input, preferredSurface: 'chat' })).toMatchObject({
    ready: true,
    cli: false,
    choice: { agent: 'dsh', route: 'structured-native-chat' }
  })
  expect(resolveAgentMenuSelection(input)).toMatchObject({
    ready: false,
    choice: { agent: 'dsh', route: 'terminal-tui' }
  })
})
