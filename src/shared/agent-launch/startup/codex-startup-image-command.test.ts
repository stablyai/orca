import { describe, expect, it } from 'vitest'
import { recognizeAgentLaunchCommand } from './agent-command-line-intent'
import {
  hasCodexNativeDraftFlag,
  isCodexStartupCommand,
  shouldUseShellReadyStartupDelivery
} from './codex-startup-delivery'
import {
  unwrapCodexStartupImageCommand,
  withCodexStartupImageCommand
} from './codex-startup-image-command'

describe('unwrapCodexStartupImageCommand', () => {
  it.each([
    ['command codex --model gpt-5', 'codex --model gpt-5'],
    ['exec codex --model gpt-5', 'codex --model gpt-5'],
    ['env FOO=bar codex --model gpt-5', 'codex --model gpt-5'],
    ['env /usr/local/bin/codex --model gpt-5', '/usr/local/bin/codex --model gpt-5']
  ])('unwraps POSIX-prefixed wrapper for %s', (rawCommand, expectedUnwrapped) => {
    const wrapped = withCodexStartupImageCommand(rawCommand, 'posix')
    expect(wrapped).not.toBe(rawCommand)
    expect(unwrapCodexStartupImageCommand(wrapped)).toBe(expectedUnwrapped)
    expect(recognizeAgentLaunchCommand(wrapped)?.agent).toBe('codex')
    expect(isCodexStartupCommand(wrapped)).toBe(true)
  })

  it('preserves Codex draft and shell-ready delivery detection for env-prefixed POSIX wrappers', () => {
    const wrapped = withCodexStartupImageCommand(
      'env CODEX_PROFILE=work codex --prefill "fix bug"',
      'posix'
    )
    expect(hasCodexNativeDraftFlag(wrapped)).toBe(true)
    expect(
      shouldUseShellReadyStartupDelivery({ command: wrapped, shellPath: '/bin/zsh' })
    ).toBe(true)
  })

  it('does not unwrap unrelated commands that contain the POSIX wrapper text as an argument', () => {
    const wrapped = withCodexStartupImageCommand('/usr/local/bin/codex --model x', 'posix')
    const echoed = `echo ${JSON.stringify(wrapped)}`
    expect(unwrapCodexStartupImageCommand(echoed)).toBe(echoed)
    expect(recognizeAgentLaunchCommand(echoed)).toBeNull()
  })
})
