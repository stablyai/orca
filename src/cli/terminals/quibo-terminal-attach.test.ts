import { describe, expect, it } from 'vitest'
import type { RuntimeTerminalSummary } from '../../shared/terminal/runtime/runtime-terminal-contracts'
import { pickAttachTarget } from './terminal-attach'

const terminal = (
  handle: string,
  more: Partial<RuntimeTerminalSummary> = {}
): RuntimeTerminalSummary => ({
  handle,
  ptyId: handle,
  worktreeId: 'shop',
  worktreePath: '/work/shop',
  branch: 'main',
  tabId: 'tab',
  leafId: 'leaf',
  title: handle,
  connected: true,
  writable: true,
  lastOutputAt: null,
  preview: '',
  agentIdentity: 'claude',
  ...more
})

const pick = (terminals: RuntimeTerminalSummary[], truncated = false) =>
  pickAttachTarget({ terminals, truncated })

describe('quibo terminal attach', () => {
  it('names every agent instead of picking one of several', () => {
    const agents = [terminal('term_a'), terminal('term_b', { lastOutputAt: 5 })]
    expect(() => pick(agents)).toThrow(/2 terminals run there[^]*term_a[^]*term_b/)
    expect(() => pick([terminal('term_a')], true)).toThrow('Too many terminals')
  })

  it('takes the only live agent, and never one that ended', () => {
    const shell = terminal('term_shell', { agentIdentity: undefined })
    const ended = terminal('term_old', { verdict: 'exited' })
    expect(pick([shell, ended, terminal('term_a')]).handle).toBe('term_a')
    expect(() => pick([ended])).toThrow('No agent terminal')
  })
})
