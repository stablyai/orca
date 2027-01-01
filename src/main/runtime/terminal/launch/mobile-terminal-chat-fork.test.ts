import { expect, it } from 'vitest'
import { buildMobileTerminalChatFork } from './mobile-terminal-chat-fork'

it('keeps the chat copy on a phone terminal fork and refuses a disabled or missing copy', () => {
  const copy = {
    agent: 'claude' as const,
    id: 'claude.gateway',
    name: 'Gateway',
    command: 'gateway',
    args: '--verbose',
    env: { CLAUDE_CONFIG_DIR: 'copy-home' }
  }
  const launch = (agentCopies: (typeof copy & { disabled?: true })[]) =>
    buildMobileTerminalChatFork({
      runtime: {
        platform: process.platform,
        pty: { shellOverride: undefined, terminalWindowsWslDistro: null }
      },
      prepared: {
        useRealCodexHome: false,
        cliForkSource: {
          agent: 'claude',
          sourceAgent: 'claude',
          agentCopy: 'claude.gateway',
          sessionId: 'session-a',
          cwd: process.cwd(),
          filePath: 'history.jsonl',
          codexHome: null,
          executionHostPlatform: process.platform
        }
      },
      settings: { agentCopies }
    })
  const result = launch([copy])
  expect(result.command).toMatch(/gateway.*--verbose.*--resume.*session-a.*--fork-session/)
  expect(result.env).toMatchObject({ CLAUDE_CONFIG_DIR: 'copy-home' })
  expect(result.launchConfig?.agentCopy).toBe('claude.gateway')
  expect(() => launch([])).toThrow('Unknown agent copy')
  expect(() => launch([{ ...copy, disabled: true }])).toThrow('turned off')
})
