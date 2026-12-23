import { describe, expect, it } from 'vitest'
import type { RuntimeTerminalRead } from '../../shared/terminal/runtime/runtime-terminal-contracts'
import { quoteCliCommandArgument } from '../arguments/shell-command-quote'
import { resolveInvokedCliCommand } from '../orchestration/recovery/runtime-compatibility'
import { formatTerminalClose, formatTerminalRead } from './terminal-format'

const page = (overrides: Partial<RuntimeTerminalRead> = {}): RuntimeTerminalRead => ({
  handle: 'term_active',
  status: 'running',
  tail: ['line'],
  truncated: false,
  limited: true,
  nextCursor: '42',
  latestCursor: '50',
  ...overrides
})

const command = resolveInvokedCliCommand()

describe('terminal read output', () => {
  it('pages the same terminal, page size and host the cursor came from', () => {
    const output = formatTerminalRead(
      { terminal: page() },
      { terminal: 'my build term', limit: 20, serverFlag: '--environment build-server' }
    )

    expect(output).toContain(
      `warning: output limited; continue with ${command} terminal read --terminal ${quoteCliCommandArgument('my build term')} --limit 20 --environment build-server --cursor 42`
    )
  })

  it('leaves an omitted terminal to the active one', () => {
    const output = formatTerminalRead({ terminal: page() })

    expect(output).toContain(
      `warning: output limited; continue with ${command} terminal read --cursor 42`
    )
  })

  it('keeps the page size when paging retained history from its oldest cursor', () => {
    const output = formatTerminalRead(
      { terminal: page({ nextCursor: '50', oldestCursor: '10' }) },
      { limit: 20 }
    )

    expect(output).toContain(
      `warning: output limited; page retained output with ${command} terminal read --limit 20 --cursor 10`
    )
  })

  it('still asks for a page size when retained history is paged without one', () => {
    const output = formatTerminalRead({ terminal: page({ nextCursor: '50', oldestCursor: '10' }) })

    expect(output).toContain(
      `warning: output limited; page retained output with ${command} terminal read --cursor 10 --limit <count>`
    )
  })
})

it.each([
  [{ ptyKilled: true }, 'Closed terminal tab tab-1 (term_1). PTY killed.'],
  [
    { ptyKilled: false, ptyStopVerdict: 'live' as const },
    'Closed terminal tab tab-1 (term_1). The PTY is live.'
  ],
  [
    { ptyKilled: false, ptyStopVerdict: 'unverifiable' as const, ptyStopReason: 'host offline' },
    'Closed terminal tab tab-1 (term_1). The PTY was not confirmed stopped: host offline.'
  ]
])('describes the PTY stop for a tab close %#', (stop, expected) => {
  expect(
    formatTerminalClose({ close: { handle: 'term_1', tabId: 'tab-1', closeMode: 'tab', ...stop } })
  ).toBe(expected)
})
