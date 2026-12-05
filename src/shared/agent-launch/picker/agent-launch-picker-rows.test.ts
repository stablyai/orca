import { expect, it } from 'vitest'
import { usableAgentMenuRows, type NewTabAgentMenuRow } from './agent-launch-picker-rows'

it('keeps ready harnesses, falls back to install-first chats only when none are ready, and drops unavailable chats', () => {
  const readyChat: NewTabAgentMenuRow = { kind: 'chat', agent: 'claude', executionHostId: 'local' }
  const readyCli: NewTabAgentMenuRow = { kind: 'cli', agent: 'codex' }
  const readyCliWithChat: NewTabAgentMenuRow = { kind: 'cli', agent: 'opencode', chat: true }
  const readyTerminal: NewTabAgentMenuRow = { kind: 'terminal', agent: 'droid' }
  const setupChat: NewTabAgentMenuRow = {
    kind: 'chat',
    agent: 'grok',
    setup: true,
    executionHostId: 'local'
  }
  const unavailableChat: NewTabAgentMenuRow = {
    kind: 'chat-unavailable',
    agent: 'cursor',
    reason: 'not-on-host'
  }

  expect(
    usableAgentMenuRows([
      readyChat,
      setupChat,
      unavailableChat,
      readyCli,
      readyCliWithChat,
      readyTerminal
    ])
  ).toEqual([readyChat, readyCli, readyCliWithChat, readyTerminal])

  expect(usableAgentMenuRows([setupChat, unavailableChat])).toEqual([setupChat])
  expect(usableAgentMenuRows([unavailableChat])).toEqual([])
  expect(usableAgentMenuRows([])).toEqual([])
})
