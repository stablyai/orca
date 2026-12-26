import { describe, expect, it } from 'vitest'
import { slackSetPostAs, slackSetUpApp } from './bot-slack-operations'

const rpcReply = (result: unknown) => ({ id: 'rpc-1', ok: true as const, result })

describe('mobile Slack host refusal parsing', () => {
  it('caps slack_refused detail at 500 characters and redacts Slack tokens and control chars', () => {
    const longRefusal = slackSetUpApp.interpret(
      rpcReply({ ok: false, error: 'slack_refused', detail: 'x'.repeat(600) })
    )
    expect(longRefusal).toStrictEqual({
      ok: false,
      error: 'slack_refused',
      detail: 'x'.repeat(500)
    })

    const redacted = slackSetPostAs.interpret(
      rpcReply({
        ok: false,
        error: 'slack_refused',
        detail:
          'bad\u202e\n xoxe.xoxp-1-AbC123-def and xoxb-1-abc_def_ghi and xapp-1-A0-xyz and xwfp-1-Ab_c-9 '
      })
    )
    expect(redacted).toStrictEqual({
      ok: false,
      error: 'slack_refused',
      detail: 'bad [token] and [token] and [token] and [token]'
    })
  })
})
