import { describe, expect, it } from 'vitest'
import { buildWeixinDiagnosticsBundle } from './weixin-diagnostics'
import type { WeixinAccountCredential } from './weixin-credential-store'

const CREDENTIAL: WeixinAccountCredential = {
  ilinkBotId: 'ilink_secret_account',
  botToken: 'token-never-exported',
  baseUrl: 'https://ilinkai.weixin.qq.com',
  botId: 'bot-scout',
  ownerUserId: 'wxid_owner',
  updatedAt: '2026-12-14T00:00:00.000Z'
}

describe('Weixin diagnostics', () => {
  it('exports states and counts without the account id, host, token or message text', () => {
    const bundle = buildWeixinDiagnosticsBundle({
      credential: CREDENTIAL,
      poller: {
        pollState: 'connected',
        transitions: [{ at: '2026-12-14T00:00:00.000Z', from: 'connecting', to: 'connected' }],
        apiErrors: [
          {
            at: '2026-12-14T00:00:01.000Z',
            method: 'getUpdates',
            httpStatus: 200,
            kind: 'business'
          }
        ]
      },
      replyProblem: 'reply_context_missing',
      pendingOwner: true,
      ignores: [{ reason: 'group_message' }, { reason: 'group_message' }, { reason: 'no_context' }],
      orcaVersion: '1.4.214'
    })
    const json = JSON.stringify(bundle)
    expect(json).not.toContain('ilink_secret_account')
    expect(json).not.toContain('wxid_owner')
    expect(json).not.toContain('token-never-exported')
    expect(json).not.toContain('ilinkai.weixin.qq.com')
    expect(bundle).toMatchObject({
      connector: 'weixin',
      account: { connected: true, ownerConfirmed: true, ownerPending: true },
      pollState: 'connected',
      replyProblem: 'reply_context_missing',
      ignoredCounts: { group_message: 2, no_context: 1 }
    })
  })

  it('counts only the ignores it is handed, so one account never sees another', () => {
    const first = buildWeixinDiagnosticsBundle({
      credential: CREDENTIAL,
      poller: null,
      ignores: [{ reason: 'not_owner' }],
      orcaVersion: '1.4.214'
    })
    const second = buildWeixinDiagnosticsBundle({
      credential: { ...CREDENTIAL, ownerUserId: undefined },
      poller: null,
      ignores: [],
      orcaVersion: '1.4.214'
    })
    expect(first.ignoredCounts).toEqual({ not_owner: 1 })
    expect(second.ignoredCounts).toEqual({})
    expect(second.account).toMatchObject({ connected: false, ownerConfirmed: false })
  })
})
