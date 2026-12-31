import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Bot } from '#shared/bot-types'
import { LOCAL_CONNECTOR_CREDENTIALS_UNREADABLE } from '#shared/connectors/local-connector-host-contract'
import { setSecretStore } from '#shared/secure-storage/secret-store'
import { LarkCredentialStore } from '../../../../../lark/lark-credential-store'
import { LarkHostService } from '../../../../../lark/lark-host-service'
import { LarkApiError, LarkRestClient } from '../../../../../lark/lark-rest-client'
import { LarkStateStore } from '../../../../../lark/lark-state-store'
import { getMainHttpClient } from '../../../../../network/http-client'
import { setActiveSink } from '../../../../../observability/tracer'
import type { RpcContext } from '../../../core'
import { applyBotUpdates } from '#shared/rpc-contract/bots-params'
import { DESKTOP_RPC_CALLER, LOCAL_CLI_RPC_CALLER } from '../../../callers/rpc-caller-identity'
import { botShareListedBots } from '../../../../../bots/team-share/bot-share-access'
import { updateBot } from '../../bots-update'
import { BOT_LARK_METHODS } from './bots-lark'

const APP_ID = 'cli_a1b2c3d4e5f60001'
const APP_ID_QR = 'cli_a1b2c3d4e5f60002'
const APP_SECRET = 'sec_never_leak_9999'
const SECRET_STORE_SLOT = Symbol.for('orca.host.secretStore')

async function callMethod<T>(name: string, params: unknown, ctx: RpcContext): Promise<T> {
  const method = BOT_LARK_METHODS.find((m) => m.name === name)
  if (!method) {
    throw new Error(`Missing RPC method ${name}`)
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: dynamic RPC dispatch by name in unit test
  return (method.handler as (p: unknown, c: RpcContext) => Promise<T>)(params, ctx)
}

function makeBot(larkApps: Bot['larkApps'] = []): Bot {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: minimal Bot record for RPC unit tests
  return {
    id: 'bot-scout',
    name: 'Scout',
    hostId: 'local',
    folder: 'scout',
    folderWorkspaceId: 'ws-scout',
    agent: 'codex',
    avatar: null,
    paused: false,
    notifications: { needsInput: true, done: true },
    members: [
      { source: 'lark', id: 'ou_daniel', workspaceId: APP_ID, label: 'Daniel Cho' },
      { source: 'lark', id: 'ou_priya', workspaceId: APP_ID_QR, label: 'Priya Nair' }
    ],
    slack: null,
    linear: null,
    github: null,
    larkApps,
    chatSessionId: null,
    createdAt: 1_700_000_000_000
  } as unknown as Bot
}

function jsonResponse(body: Record<string, unknown>, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' }
  })
}

describe('BOT_LARK_METHODS', () => {
  let tmpDir: string
  let previousSecretStore: PropertyDescriptor | undefined
  let store: LarkCredentialStore
  let stateStore: LarkStateStore
  let host: LarkHostService
  let bots: Bot[]
  let ctx: RpcContext

  beforeEach(() => {
    tmpDir = mkdtempSync(join(tmpdir(), 'orca-lark-rpc-'))
    previousSecretStore = Object.getOwnPropertyDescriptor(globalThis, SECRET_STORE_SLOT)
    setSecretStore({
      isEncryptionAvailable: () => true,
      describeProtectionGap: () => null,
      encryptString: (plaintext) => Buffer.from(plaintext, 'utf-8'),
      decryptString: (ciphertext) => ciphertext.toString('utf-8')
    })
    store = new LarkCredentialStore(join(tmpDir, 'lark-apps.enc'))
    stateStore = new LarkStateStore(join(tmpDir, 'lark-state.json'))
    bots = [makeBot()]
    host = new LarkHostService({
      userDataPath: tmpDir,
      credentialStore: store,
      stateStore,
      getBots: () => bots,
      seam: () => null,
      host: () => ({}),
      connectRetryBaseMs: 25
    })
    vi.spyOn(host.wsManager, 'connectApp').mockResolvedValue(true)
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: minimal RpcContext carrying runtime.parts.bots.records and runtime.parts.bots.larkHost
    ctx = {
      runtime: {
        parts: {
          bots: {
            larkHost: host,
            records: {
              list: () => bots,
              workChoices: () => ({ codeWork: 'self', questions: 'chat' }),
              update: async (id: string, updater: (saved: Bot) => Partial<Bot>) => {
                bots = bots.map((b) => (b.id === id ? { ...b, ...updater(b) } : b))
                return bots.find((b) => b.id === id)
              }
            }
          }
        }
      }
    } as unknown as RpcContext
  })

  function makeRecoveryCtx(
    recoverWith: (overwrite: () => Promise<unknown>) => Promise<unknown>
  ): RpcContext {
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: minimal RpcContext whose host must be recovered from unreadable credentials.
    return {
      runtime: {
        parts: {
          bots: {
            larkHost: null,
            larkHostLifecycle: {
              ensureStarted: async () => ({
                status: 'failed',
                reason: LOCAL_CONNECTOR_CREDENTIALS_UNREADABLE
              }),
              startIfConfigured: vi.fn(),
              recoverWith,
              credentialFilePath: () => join(tmpDir, 'lark-apps.enc')
            },
            records: ctx.runtime.parts.bots.records
          }
        }
      }
    } as unknown as RpcContext
  }

  afterEach(async () => {
    if (previousSecretStore) {
      Object.defineProperty(globalThis, SECRET_STORE_SLOT, previousSecretStore)
    } else {
      Reflect.deleteProperty(globalThis, SECRET_STORE_SLOT)
    }
    vi.restoreAllMocks()
    host.stop()
    rmSync(tmpDir, { recursive: true, force: true })
  })

  it.each([
    { phase: 'registration', recoversHost: false },
    { phase: 'access probe', recoversHost: false },
    // Recovery writes credentials inside overwriteAndStart, so only the check before it stops the link.
    { phase: 'access probe', recoversHost: true }
  ])(
    'does not install an app when QR setup is cancelled during the $phase (recovers host: $recoversHost)',
    async ({ phase, recoversHost }) => {
      const pollCtx = recoversHost
        ? makeRecoveryCtx(async (overwrite) => {
            await overwrite()
            return { status: 'ready', host }
          })
        : ctx
      const started = Promise.withResolvers<void>()
      const resume = Promise.withResolvers<void>()
      vi.spyOn(getMainHttpClient(), 'fetch')
        .mockResolvedValueOnce(jsonResponse({ ok: true }))
        .mockResolvedValueOnce(
          jsonResponse({
            device_code: 'dev_cancel',
            verification_uri: 'https://accounts.feishu.cn/'
          })
        )
        .mockImplementation(async () => {
          if (phase === 'registration') {
            started.resolve()
            await resume.promise
          }
          return jsonResponse({
            client_id: APP_ID_QR,
            client_secret: APP_SECRET,
            user_info: { open_id: 'ou_owner_maya' }
          })
        })
      vi.spyOn(LarkRestClient.prototype, 'probeAccess').mockImplementation(async () => {
        if (phase === 'access probe') {
          started.resolve()
          await resume.promise
        }
        return { status: 'connected', groupMsgStatus: 'active' }
      })

      const { value } = await callMethod<{ value: { sessionId: string } }>(
        'bots.lark.startQr',
        { botId: 'bot-scout', region: 'feishu' },
        pollCtx
      )
      const { sessionId } = value
      const poll = callMethod('bots.lark.pollQr', { sessionId }, pollCtx)
      await started.promise
      await callMethod('bots.lark.cancelQr', { sessionId }, pollCtx)
      resume.resolve()
      const result = await poll
      expect(await store.getApp(APP_ID_QR)).toBeNull()
      expect(bots[0]?.larkApps).toEqual([])
      expect(result).toEqual({ ok: true, value: { status: 'expired' } })
    }
  )

  it('does not save credentials when QR setup is cancelled while another setup recovers the host', async () => {
    const recoveryStarted = Promise.withResolvers<void>()
    const otherRecovery = Promise.withResolvers<void>()
    const recoverWith = vi.fn(async () => {
      recoveryStarted.resolve()
      await otherRecovery.promise
      return { status: 'ready', host } as const
    })
    const recoveryCtx = makeRecoveryCtx(recoverWith)
    vi.spyOn(getMainHttpClient(), 'fetch')
      .mockResolvedValueOnce(jsonResponse({ ok: true }))
      .mockResolvedValueOnce(
        jsonResponse({
          device_code: 'dev_recover',
          verification_uri: 'https://accounts.feishu.cn/'
        })
      )
      .mockResolvedValue(
        jsonResponse({
          client_id: APP_ID_QR,
          client_secret: APP_SECRET,
          user_info: { open_id: 'ou_owner_maya' }
        })
      )
    vi.spyOn(LarkRestClient.prototype, 'probeAccess').mockResolvedValue({
      status: 'connected',
      groupMsgStatus: 'active'
    })

    const { value } = await callMethod<{ value: { sessionId: string } }>(
      'bots.lark.startQr',
      { botId: 'bot-scout', region: 'feishu' },
      recoveryCtx
    )
    const poll = callMethod('bots.lark.pollQr', { sessionId: value.sessionId }, recoveryCtx)
    await recoveryStarted.promise
    await callMethod('bots.lark.cancelQr', { sessionId: value.sessionId }, recoveryCtx)
    otherRecovery.resolve()

    expect(await poll).toEqual({ ok: true, value: { status: 'expired' } })
    expect(recoverWith).toHaveBeenCalledTimes(1)
    expect(await store.getApp(APP_ID_QR)).toBeNull()
    expect(bots[0]?.larkApps).toEqual([])
  })

  it('saves no secret on manual connect for an unknown agent, an App ID another agent holds, or a malformed App ID', async () => {
    await host.start()
    bots = [makeBot(), { ...makeBot([{ appId: APP_ID_QR, region: 'feishu' }]), id: 'bot-pip' }]
    const probe = vi.spyOn(LarkRestClient.prototype, 'probeAccess')
    const connect = (botId: string, appId: string): Promise<unknown> =>
      callMethod(
        'bots.lark.connectManual',
        { botId, region: 'feishu', appId, appSecret: APP_SECRET },
        ctx
      )

    expect(await connect('bot-gone', APP_ID)).toEqual({ ok: false, error: 'bot_not_found' })
    expect(await connect('bot-scout', APP_ID_QR)).toEqual({
      ok: false,
      error: 'app_already_linked'
    })
    expect(await connect('bot-scout', 'cli_notanappid')).toEqual({
      ok: true,
      value: { status: 'auth_error', error: 'invalid_credentials' }
    })
    expect(probe).not.toHaveBeenCalled()
    expect(await store.listApps()).toEqual([])
  })

  it('classifies manual connect failures, strips secrets from logs and details, and keeps auth errors unchanged', async () => {
    await host.start()
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    const probeSpy = vi.spyOn(LarkRestClient.prototype, 'probeAccess')
    const connect = () =>
      callMethod<{ ok: boolean; error?: string; detail?: string; value?: unknown }>(
        'bots.lark.connectManual',
        { botId: 'bot-scout', region: 'feishu', appId: APP_ID, appSecret: APP_SECRET },
        ctx
      )

    // Platform policy (21001)
    probeSpy.mockRejectedValueOnce(
      new LarkApiError({
        httpStatus: 200,
        code: 21001,
        apiMessage: 'Access denied due to platform policy.',
        path: '/open-apis/auth/v3/tenant_access_token/internal'
      })
    )
    expect(await connect()).toEqual({ ok: false, error: 'platform_policy' })
    expect(warnSpy).toHaveBeenLastCalledWith('[lark] connectManual failed', {
      region: 'feishu',
      step: '/open-apis/auth/v3/tenant_access_token/internal',
      code: 21001,
      error: 'platform_policy',
      message: 'Access denied due to platform policy.'
    })

    // App without bot feature (11205 & 230006)
    for (const [code, msg] of [
      [11205, 'app do not have bot'],
      [230006, 'Bot ability is not activated.']
    ] as const) {
      probeSpy.mockRejectedValueOnce(
        new LarkApiError({ httpStatus: 200, code, apiMessage: msg, path: '/open-apis/bot/v3/info' })
      )
      expect(await connect()).toEqual({ ok: false, error: 'bot_feature_disabled' })
      expect(warnSpy).toHaveBeenLastCalledWith(
        '[lark] connectManual failed',
        expect.objectContaining({ step: '/open-apis/bot/v3/info', code, message: msg })
      )
    }

    // Network, proxy, certificate, and non-JSON proxy/gateway HTTP failures (407, 502)
    for (const err of [
      new Error('net::ERR_PROXY_CONNECTION_FAILED'),
      new Error('net::ERR_CERT_AUTHORITY_INVALID'),
      Object.assign(new TypeError('fetch failed'), { cause: { code: 'ECONNREFUSED' } }),
      new LarkApiError({
        httpStatus: 407,
        code: null,
        apiMessage: 'HTTP 407',
        path: '/open-apis/auth/v3/tenant_access_token/internal'
      }),
      new LarkApiError({
        httpStatus: 502,
        code: null,
        apiMessage: 'HTTP 502',
        path: '/open-apis/auth/v3/tenant_access_token/internal'
      })
    ]) {
      probeSpy.mockRejectedValueOnce(err)
      expect(await connect()).toEqual({ ok: false, error: 'network_error' })
    }

    // Unclassified Feishu API error surfaces reason + code, strips appSecret/Bearer, keeps ordinary prose intact
    const spans: unknown[] = []
    setActiveSink({
      push: (rec) => spans.push(rec),
      flush: () => undefined,
      close: () => undefined
    })
    try {
      probeSpy.mockRejectedValueOnce(
        new LarkApiError({
          httpStatus: 200,
          code: 10019,
          apiMessage: `tenant access token: invalid for a-very-long-app-name (${APP_SECRET}, Bearer t-secretToken12345)`,
          path: '/open-apis/auth/v3/tenant_access_token/internal'
        })
      )
      const refused = await connect()
      expect(refused).toEqual({
        ok: false,
        error: 'api_refused',
        detail:
          'tenant access token: invalid for a-very-long-app-name ([redacted], Bearer [redacted]) (10019)'
      })
      const logged = JSON.stringify(warnSpy.mock.calls.at(-1))
      expect(logged).toContain('/open-apis/auth/v3/tenant_access_token/internal')
      expect(logged).toContain('10019')
      expect(logged).not.toContain(APP_SECRET)
      expect(logged).not.toContain('t-secretToken12345')
      expect(spans).toHaveLength(1)
      const traced = JSON.stringify(spans[0])
      expect(traced).toContain('lark.connect-manual')
      expect(traced).toContain('10019')
      expect(traced).not.toContain(APP_SECRET)
      expect(traced).not.toContain('t-secretToken12345')
    } finally {
      setActiveSink(null)
    }

    // Local non-network error (e.g. keychain) logs sanitized message without leaking raw detail
    probeSpy.mockRejectedValueOnce(new Error(`safeStorage failed for ${APP_SECRET}`))
    expect(await connect()).toEqual({ ok: false, error: 'connect_failed' })
    expect(JSON.stringify(warnSpy.mock.calls.at(-1))).not.toContain(APP_SECRET)

    // Wrong credentials keeps existing invalid_credentials response
    probeSpy.mockResolvedValueOnce({
      status: 'auth_error',
      groupMsgStatus: 'unknown',
      errorCode: 10014
    })
    expect(await connect()).toEqual({
      ok: true,
      value: { status: 'auth_error', error: 'invalid_credentials' }
    })
  })

  it('preserves requireMentionInGroupTopics across credential rotation for the same app and region', async () => {
    await host.start()
    await store.saveApp({
      appId: APP_ID,
      appSecret: 'sec_old_secret',
      region: 'feishu',
      botId: 'bot-scout',
      ownerOpenId: 'ou_owner_ada',
      botOpenId: 'ou_bot_scout',
      botName: 'Scout'
    })
    bots = [
      makeBot([
        {
          appId: APP_ID,
          region: 'feishu',
          botName: 'Scout',
          tenantName: 'Northstar Labs',
          ownerOpenId: 'ou_owner_ada',
          requireMentionInGroupTopics: true
        }
      ])
    ]
    vi.spyOn(LarkRestClient.prototype, 'probeAccess').mockResolvedValueOnce({
      status: 'connected',
      groupMsgStatus: 'active',
      botOpenId: 'ou_bot_scout',
      botName: 'Scout'
    })
    const res = await callMethod<{ ok: boolean; value?: { status: string } }>(
      'bots.lark.connectManual',
      {
        botId: 'bot-scout',
        region: 'feishu',
        appId: APP_ID,
        appSecret: APP_SECRET,
        replaceAppId: APP_ID
      },
      ctx
    )
    expect(res).toMatchObject({ ok: true, value: { status: 'connected' } })
    expect(bots[0]?.larkApps).toEqual([
      expect.objectContaining({
        appId: APP_ID,
        region: 'feishu',
        requireMentionInGroupTopics: true
      })
    ])
  })

  it('refuses agent/CLI callers, teammates, and unlinked apps on bots.update while preserving owner/remote-owner management and teammate read-only view', async () => {
    bots = [
      makeBot([
        {
          appId: APP_ID,
          region: 'feishu',
          botName: 'Scout',
          ownerOpenId: 'ou_owner_secret',
          requireMentionInGroupTopics: true
        }
      ])
    ]
    vi.spyOn(ctx.runtime.parts.bots.records, 'update').mockImplementation(async (id, updater) => {
      bots = bots.map((b) => {
        if (b.id !== id) {
          return b
        }
        const patch = typeof updater === 'function' ? updater(b) : updater
        return patch ? applyBotUpdates(b, patch) : b
      })
      return bots.find((b) => b.id === id)!
    })
    const localCliCtx: RpcContext = { ...ctx, caller: LOCAL_CLI_RPC_CALLER }
    const pairedCliCtx: RpcContext = {
      ...ctx,
      caller: { kind: 'paired-device', deviceId: 'dev-remote-cli', agent: true },
      callerScope: { kind: 'runtime-paired', grants: [] }
    }
    const teammateCtx: RpcContext = {
      ...ctx,
      callerScope: { kind: 'bot-share', botId: 'bot-scout', accountId: 'acct-mate' }
    }
    for (const callerCtx of [localCliCtx, pairedCliCtx, teammateCtx]) {
      await expect(
        updateBot(
          {
            botId: 'bot-scout',
            updates: { larkTopicMention: { appId: APP_ID, requireMentionInGroupTopics: false } }
          },
          callerCtx
        )
      ).rejects.toThrow('Only the owner can change Feishu / Lark connections or settings.')
      await expect(
        updateBot(
          { botId: 'bot-scout', updates: { larkApps: [{ appId: APP_ID, region: 'feishu' }] } },
          callerCtx
        )
      ).rejects.toThrow('Only the owner can change Feishu / Lark connections or settings.')
    }
    // Ordinary non-Lark CLI bots.update fields remain allowed.
    const renamed = await updateBot(
      { botId: 'bot-scout', updates: { name: 'Scout CLI' } },
      localCliCtx
    )
    expect(renamed.bot.name).toBe('Scout CLI')
    // Remote paired owner desktop/mobile UI keeps full management of both larkTopicMention and larkApps.
    const remoteOwnerCtx: RpcContext = {
      ...ctx,
      caller: { kind: 'paired-device', deviceId: 'dev-owner-mac' },
      callerScope: { kind: 'runtime-paired', grants: [] }
    }
    const toggledOff = await updateBot(
      {
        botId: 'bot-scout',
        updates: { larkTopicMention: { appId: APP_ID, requireMentionInGroupTopics: false } }
      },
      remoteOwnerCtx
    )
    expect(toggledOff.bot.larkApps?.[0]?.requireMentionInGroupTopics).toBeUndefined()
    const remoteAppsUpdated = await updateBot(
      {
        botId: 'bot-scout',
        updates: {
          larkApps: [
            {
              appId: APP_ID,
              region: 'feishu',
              botName: 'Scout',
              ownerOpenId: 'ou_owner_secret',
              requireMentionInGroupTopics: true
            }
          ]
        }
      },
      remoteOwnerCtx
    )
    expect(remoteAppsUpdated.bot.larkApps?.[0]?.requireMentionInGroupTopics).toBe(true)
    const desktopOwnerCtx: RpcContext = {
      ...ctx,
      caller: DESKTOP_RPC_CALLER,
      callerScope: { kind: 'owner' }
    }
    await expect(
      updateBot(
        {
          botId: 'bot-scout',
          updates: { larkTopicMention: { appId: APP_ID_QR, requireMentionInGroupTopics: true } }
        },
        desktopOwnerCtx
      )
    ).rejects.toThrow('Feishu / Lark app is not connected to this bot.')
    const listed = botShareListedBots(bots, {
      botId: 'bot-scout',
      accountId: 'acct-mate'
    })
    expect(listed[0]?.larkApps).toEqual([
      { appId: APP_ID, region: 'feishu', botName: 'Scout', requireMentionInGroupTopics: true }
    ])
  })
})
