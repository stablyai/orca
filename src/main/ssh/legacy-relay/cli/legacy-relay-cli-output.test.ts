import { describe, expect, it } from 'vitest'
import { formatLegacyRelayCliResult } from './legacy-relay-cli-output'
import { SENDER_NOT_VERIFIED } from '#shared/orchestration/mailbox/sender-verification'

describe('legacy relay ask output', () => {
  it.each([
    { answer: 'from a sender Orca worked out', mark: 0, out: 'yes\n' },
    { answer: 'from an unknown sender', mark: 1, out: `[${SENDER_NOT_VERIFIED}]\nyes\n` },
    {
      answer: 'with control characters',
      mark: 1,
      sent: 'yes\r\n\u001b[2K',
      out: `[${SENDER_NOT_VERIFIED}]\nyes\n\\x1b[2K\n`
    }
  ])('marks the answer: $answer', (row) => {
    const printed = formatLegacyRelayCliResult(
      { method: 'orchestration.ask', params: {} },
      {
        id: '1',
        ok: true,
        result: { answer: row.sent ?? 'yes', sender_unverified: row.mark },
        _meta: { runtimeId: 'r' }
      },
      { handle: 'term_worker', paneKey: 'tab_w:pane', ptyId: 'pty_w' },
      new Map()
    )
    expect(printed.stdout).toBe(row.out)
  })
})
