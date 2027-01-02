import { describe, expect, it } from 'vitest'
import { formatTerminalWait } from './terminal-format'

describe('formatTerminalWait', () => {
  it('prints observedState when present and omits it cleanly for older hosts', () => {
    expect(
      formatTerminalWait({
        wait: {
          handle: 'term_1',
          condition: 'tui-idle',
          satisfied: true,
          observedState: 'tui-idle',
          status: 'running',
          exitCode: null
        }
      })
    ).toBe(
      [
        'handle: term_1',
        'condition: tui-idle',
        'satisfied: true',
        'observedState: tui-idle',
        'status: running',
        'exitCode: null'
      ].join('\n')
    )

    expect(
      formatTerminalWait({
        wait: {
          handle: 'term_worker',
          condition: 'tui-idle',
          satisfied: false,
          observedState: 'codex-cwd-prompt',
          status: 'running',
          exitCode: null,
          blockedReason: 'codex-cwd-prompt'
        }
      })
    ).toBe(
      [
        'handle: term_worker',
        'condition: tui-idle',
        'satisfied: false',
        'observedState: codex-cwd-prompt',
        'status: running',
        'exitCode: null',
        'blockedReason: codex-cwd-prompt (agent-cwd-prompt)'
      ].join('\n')
    )

    expect(
      formatTerminalWait({
        wait: {
          handle: 'term_legacy',
          condition: 'tui-idle',
          satisfied: true,
          status: 'running',
          exitCode: null
        }
      })
    ).toBe(
      [
        'handle: term_legacy',
        'condition: tui-idle',
        'satisfied: true',
        'status: running',
        'exitCode: null'
      ].join('\n')
    )
  })
})
