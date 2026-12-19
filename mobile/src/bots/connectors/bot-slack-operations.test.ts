import { describe, expect, it } from 'vitest'
import { slackSetPostAs, slackSetUpApp, slackStateRead } from './bot-slack-operations'
import { slackErrorMessage } from './mobile-slack-copy'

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

  it('drops blank detail and leaves other errors and success answers byte-identical', () => {
    expect(
      slackSetUpApp.interpret(
        rpcReply({ ok: false, error: 'slack_refused', detail: '  \n\u202e ' })
      )
    ).toStrictEqual({ ok: false, error: 'slack_refused' })

    expect(slackSetUpApp.interpret(rpcReply({ ok: false, error: 'grant_expired' }))).toStrictEqual({
      ok: false,
      error: 'grant_expired'
    })

    expect(
      slackSetUpApp.interpret(
        rpcReply({ ok: false, error: 'grant_expired', detail: 'xoxb-secret-123' })
      )
    ).toStrictEqual({ ok: false, error: 'grant_expired' })

    const app = { appId: 'A1', authorizeUrl: 'https://slack.com/oauth/v2/authorize?x=1' }
    expect(slackSetUpApp.interpret(rpcReply({ ok: true, value: app }))).toStrictEqual({
      ok: true,
      value: app
    })
  })

  it('preserves cloud refusal detail on other_host and shows unmapped codes on mobile', () => {
    const reason = 'This bot runs on another computer; change its Slack setup on that computer.'
    const parsed = slackStateRead.interpret(
      rpcReply({ ok: false, error: 'other_host', detail: reason })
    )
    expect(parsed).toStrictEqual({ ok: false, error: 'other_host', detail: reason })
    const t = (_key: string, fallback: string) => fallback
    expect(parsed.ok === false && slackErrorMessage(parsed, 'build-box', t)).toBe(reason)
    expect(slackErrorMessage({ error: 'host_key_mismatch' }, 'build-box', t)).toBe(
      'Something went wrong. Try again. (host_key_mismatch)'
    )
  })
})
