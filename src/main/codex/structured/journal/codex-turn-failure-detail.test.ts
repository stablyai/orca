import { describe, expect, it } from 'vitest'
import { CodexTurnFailures } from './codex-turn-failures'
import { CODEX_JOURNAL_ADMITTED } from './codex-structured-journal-contracts'

function failures() {
  const rows: unknown[] = []
  const turns = new CodexTurnFailures({
    activeTurn: () => 'turn-1',
    append: (_threadId, _payload, frame) => {
      rows.push(frame.body)
      return CODEX_JOURNAL_ADMITTED
    }
  })
  return { turns, rows }
}

// Frame heads as Codex sent them for Terra's dropped stream and the gateway's 502.
const STREAM_DROPPED = {
  turnId: 'turn-1',
  willRetry: false,
  error: {
    message:
      'stream disconnected before completion: Upstream websocket closed before response.completed',
    codexErrorInfo: { responseStreamDisconnected: { httpStatusCode: null } }
  }
}
const GATEWAY_OWNER = {
  turnId: 'turn-1',
  willRetry: false,
  error: {
    message:
      'unexpected status 502 Bad Gateway: Previous response owner account is unavailable; retry later., url: http://gateway.example:2455/backend-api/codex/responses',
    codexErrorInfo: { responseStreamConnectionFailed: { httpStatusCode: 502 } }
  }
}

describe("a Codex response that couldn't finish", () => {
  it('keeps the row sentence and carries Codex’s own words as a log detail', () => {
    for (const payload of [STREAM_DROPPED, GATEWAY_OWNER]) {
      const { turns, rows } = failures()
      turns.appendTerminal('notification:error', payload, payload, 'thread-1')
      expect(rows[0]).toMatchObject({
        text: "Codex couldn't finish this response. Open Details for more information.",
        failure: {
          kind: 'providerResponseFailed',
          detail: { text: payload.error.message, audience: 'log' }
        }
      })
    }
  })

  it('stores the words redacted, keeping which gateway failed', () => {
    const { turns, rows } = failures()
    const leaky = {
      ...GATEWAY_OWNER,
      error: {
        ...GATEWAY_OWNER.error,
        message:
          'unexpected status 502 Bad Gateway: Previous response owner account is unavailable; retry later., url: https://user:tok@gw.example:2455/x?api_key=abc'
      }
    }
    turns.appendTerminal('notification:error', leaky, leaky, 'thread-1')
    // The stored detail; the raw frame beside it is kept as before (bounded, behind Details).
    const detail = (text: unknown) => ({ failure: { detail: { text, audience: 'log' } } })
    expect(rows[0]).toMatchObject(detail(expect.not.stringContaining('tok')))
    expect(rows[0]).toMatchObject(detail(expect.not.stringContaining('abc')))
    expect(rows[0]).toMatchObject(detail(expect.stringContaining('gw.example:2455/x')))
    expect(rows[0]).toMatchObject(
      detail(expect.stringContaining('Previous response owner account is unavailable'))
    )
  })

  it('keeps the primary message when further details are blank or secondary', () => {
    for (const [additionalDetails, expected] of [
      ['', STREAM_DROPPED.error.message],
      ['   ', STREAM_DROPPED.error.message],
      ['after 5 of 5 retries', `${STREAM_DROPPED.error.message}\nafter 5 of 5 retries`],
      [STREAM_DROPPED.error.message, STREAM_DROPPED.error.message]
    ] as const) {
      const { turns, rows } = failures()
      const payload = { ...STREAM_DROPPED, error: { ...STREAM_DROPPED.error, additionalDetails } }
      turns.appendTerminal('notification:error', payload, payload, 'thread-1')
      expect(rows[0]).toMatchObject({ failure: { detail: { text: expected } } })
    }
  })

  it('attaches nothing when Codex wrote no words', () => {
    const { turns, rows } = failures()
    const bare = { turnId: 'turn-1', willRetry: false, error: { codexErrorInfo: 'other' } }
    turns.appendTerminal('notification:error', bare, bare, 'thread-1')
    expect(rows[0]).toMatchObject({ failure: { kind: 'providerResponseFailed' } })
    expect(rows[0]).not.toHaveProperty('failure.detail')
  })
})
