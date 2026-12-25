import { describe, expect, it } from 'vitest'
import { buildLarkDiagnosticsBundle, maskLarkAppId } from './lark-diagnostics'

describe('lark-diagnostics strict allowlist redaction', () => {
  it('masks appId and strips every secret, token, query string, username, and message body', () => {
    expect(maskLarkAppId('cli_a1b2c3d4e5f60001')).toBe('cli_****0001')
    expect(maskLarkAppId('short')).toBe('cli_****')

    const taintedInput = {
      region: 'feishu' as const,
      appId: 'cli_a1b2c3d4e5f60001',
      appSecret: 'sec_super_secret_value_12345',
      tenantAccessToken: 't-g104_secret_bearer_token',
      ownerName: 'Maya Lin',
      ownerOpenId: 'ou_owner_maya',
      tenantName: 'Northstar Labs',
      messageText: 'Confidential quarterly numbers',
      chatName: 'exec-private',
      wsState: 'connected' as const,
      wsHistory: Array.from({ length: 25 }, (_, i) => ({
        at: 1_700_000_000_000 + i,
        state: 'connected' as const,
        detail: 'token=leaked_ws_detail_secret'
      })),
      apiErrors: Array.from({ length: 25 }, (_, i) => ({
        at: 1_700_000_100_000 + i,
        path:
          i === 24
            ? '/open-apis/im/v1/chats/oc_secret_chat_77/members?user_id_type=open_id'
            : i === 23
              ? '/open-apis/contact/v3/users/ou_secret_user_88'
              : i === 22
                ? '/open-apis/im/v1/messages/om_secret_msg_99/resources/raw_secret_key_55?type=file'
                : '/open-apis/im/v1/messages/om_secret_msg_99/reply?access_token=leaked_query_secret',
        httpStatus: 429,
        code: 99991400,
        apiMessage: 'secret_body_dump'
      })),
      groupMsgStatus: 'pending_admin' as const,
      orcaVersion: '2.0.0-beta.1',
      platform: 'darwin' as const
    }

    const bundle = buildLarkDiagnosticsBundle(taintedInput)
    const json = JSON.stringify(bundle)

    expect(Object.keys(bundle).sort()).toEqual([
      'apiErrors',
      'appId',
      'groupMsgStatus',
      'orcaVersion',
      'platform',
      'region',
      'wsHistory',
      'wsState'
    ])
    expect(bundle.appId).toBe('cli_****0001')
    expect(bundle.wsHistory).toHaveLength(20)
    expect(Object.keys(bundle.wsHistory[0]!).sort()).toEqual(['at', 'state'])
    expect(bundle.apiErrors).toHaveLength(20)
    expect(bundle.apiErrors[0]?.path).toBe('/open-apis/im/v1/messages/:id/reply')
    expect(bundle.apiErrors[17]?.path).toBe('/open-apis/im/v1/messages/:id/resources/:id')
    expect(bundle.apiErrors[18]?.path).toBe('/open-apis/contact/v3/users/:id')
    expect(bundle.apiErrors[19]?.path).toBe('/open-apis/im/v1/chats/:id/members')

    for (const forbidden of [
      'cli_a1b2c3d4e5f60001',
      'sec_super_secret_value_12345',
      't-g104_secret_bearer_token',
      'Maya Lin',
      'ou_owner_maya',
      'Northstar Labs',
      'Confidential quarterly numbers',
      'exec-private',
      'leaked_ws_detail_secret',
      'leaked_query_secret',
      'om_secret_msg_99',
      'raw_secret_key_55',
      'oc_secret_chat_77',
      'ou_secret_user_88',
      'secret_body_dump'
    ]) {
      expect(json).not.toContain(forbidden)
    }
  })
})
