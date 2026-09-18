import { describe, expect, it } from 'vitest'
import { resolveTerminalOrchestrationCliCommand } from './workers/launch/orchestration-cli-command'

describe('resolveTerminalOrchestrationCliCommand', () => {
  it('uses orca-ide for native Linux hosts', () => {
    expect(
      resolveTerminalOrchestrationCliCommand({
        connectionId: null,
        isWsl: false,
        worktreeId: 'repo::/home/alice/repo',
        hostPlatform: 'linux'
      })
    ).toBe('orca-ide')
  })
})
