import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Bot } from '../../../../shared/bot-types'
import { BOT_LARK_OFF } from '../../../../shared/connector-bot-lark-contract'
import { LOCAL_CONNECTOR_CREDENTIALS_UNREADABLE } from '../../../../shared/connectors/local-connector-host-contract'
import { setSecretStore } from '../../../../shared/secure-storage/secret-store'
import { FakeLarkServer } from '../../../lark/__tests__/fake-lark-server'
import { LarkCredentialStore } from '../../../lark/lark-credential-store'
import { LarkHostService } from '../../../lark/lark-host-service'
import { LarkRestClient } from '../../../lark/lark-rest-client'
import { LarkStateStore } from '../../../lark/lark-state-store'
import type { RpcContext } from '../core'
import { setStructuredAgentSessionHost } from '../../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import type { StructuredAgentSessionHost } from '../../../native-chat/agent-session-wire/host/structured-agent-session-host'
import { BotLarkPostOwner } from '../../../../shared/rpc-contract/bots-connector-setup-params'
import { ORCA_CLOUD_LARK_CONNECTOR_FLAG } from '../../../../shared/orca-profiles/orca-cloud-capabilities'
import { createDefaultLocalOrcaProfile } from '../../../../shared/orca-profiles/orca-profiles'
import { folderWorkspaceKey } from '../../../../shared/workspace/identity/workspace-scope'
import {
  initializeActiveTeamProfile,
  observeActiveTeamSession
} from '../../../orca-profiles/cloud-auth/active-team-capabilities'
import { BOT_LARK_METHODS } from './bots-lark'

const APP_ID = 'cli_a1b2c3d4e5f60001'
const APP_ID_QR = 'cli_a1b2c3d4e5f60002'
const APP_SECRET = 'sec_never_leak_9999'
const SECRET_STORE_SLOT = Symbol.for('orca.host.secretStore')
/** A chat in the bot's home: how `bots.lark.postOwner` recognises the caller's chat as a bot's. */
const BOT_CHAT = 'sess-bot-scout-home'

function installBotChatSessions(): void {
  const store = {
    getConversation: (sessionId: string) =>
      sessionId === BOT_CHAT ? { location: { workspaceId: folderWorkspaceKey('ws-scout') } } : null
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: botOfSession reads only deps.store.getConversation(id).location.workspaceId.
  setStructuredAgentSessionHost({ deps: { store } } as unknown as StructuredAgentSessionHost)
}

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
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: minimal RpcContext carrying runtime.bots and runtime.larkHost
    ctx = {
      runtime: {
        larkHost: host,
        bots: {
          assertEnabled: () => {},
          list: () => bots,
          update: async (id: string, updater: (saved: Bot) => Partial<Bot>) => {
            bots = bots.map((b) => (b.id === id ? { ...b, ...updater(b) } : b))
            return bots.find((b) => b.id === id)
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
        bots: ctx.runtime.bots,
        larkHost: null,
        larkHostLifecycle: {
          ensureStarted: async () => ({
            status: 'failed',
            reason: LOCAL_CONNECTOR_CREDENTIALS_UNREADABLE
          }),
          startIfConfigured: vi.fn(),
          recoverWith,
          credentialFilePath: () => join(tmpDir, 'lark-apps.enc')
        }
      }
    } as unknown as RpcContext
  }

  afterEach(async () => {
    setStructuredAgentSessionHost(null)
    if (previousSecretStore) {
      Object.defineProperty(globalThis, SECRET_STORE_SLOT, previousSecretStore)
    } else {
      Reflect.deleteProperty(globalThis, SECRET_STORE_SLOT)
    }
    vi.restoreAllMocks()
    host.stop()
    rmSync(tmpDir, { recursive: true, force: true })
  })

  it('returns empty state without booting a lazy host when no apps are configured, boots on demand, and returns BOT_LARK_OFF when disabled by cloud override', async () => {
    const ensureLarkHost = vi.fn(async (opts?: { ifConfigured?: boolean }) =>
      opts?.ifConfigured ? ({ status: 'idle' } as const) : ({ status: 'ready', host } as const)
    )
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: minimal RpcContext for lazy-boot test.
    const lazyCtx = {
      runtime: {
        bots: ctx.runtime.bots,
        larkHost: null,
        larkHostLifecycle: {
          ensureStarted: ensureLarkHost,
          startIfConfigured: vi.fn(),
          recoverWith: vi.fn(),
          credentialFilePath: () => ''
        }
      }
    } as unknown as RpcContext

    expect(await callMethod('bots.lark.state', null, lazyCtx)).toEqual({
      ok: true,
      value: { apps: [] }
    })
    expect(ensureLarkHost).toHaveBeenCalledWith({ ifConfigured: true })

    expect(await callMethod('bots.lark.cancelQr', { sessionId: 'sess-lazy' }, lazyCtx)).toEqual({
      ok: true,
      value: undefined
    })
    expect(ensureLarkHost).toHaveBeenLastCalledWith(undefined)
    expect(ensureLarkHost).toHaveBeenCalledTimes(2)

    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: minimal RpcContext without host installer.
    const noHostCtx = {
      runtime: {
        bots: ctx.runtime.bots,
        larkHost: null,
        larkHostLifecycle: null
      }
    } as unknown as RpcContext
    expect(await callMethod('bots.lark.state', null, noHostCtx)).toEqual({
      ok: false,
      error: BOT_LARK_OFF
    })
    expect(await callMethod('bots.lark.cancelQr', { sessionId: 'sess-none' }, noHostCtx)).toEqual({
      ok: false,
      error: BOT_LARK_OFF
    })

    const identity = {
      userId: 'user_lark_off',
      cloudProfileId: 'cloud_lark_off',
      email: 'off@example.test',
      linkedAt: 1
    }
    const profile = { ...createDefaultLocalOrcaProfile(1), cloud: identity }
    initializeActiveTeamProfile('/orca', profile)
    observeActiveTeamSession('/orca', profile.id, {
      accessToken: 'access',
      refreshToken: 'refresh',
      expiresAt: 2,
      identity,
      capabilities: { flags: { [ORCA_CLOUD_LARK_CONNECTOR_FLAG]: false }, refreshedAt: 1 }
    })
    try {
      installBotChatSessions()
      const sampleParams: Record<string, unknown> = {
        'bots.lark.state': null,
        'bots.lark.startQr': { botId: 'bot-scout', region: 'feishu' },
        'bots.lark.pollQr': { sessionId: 'sess-1' },
        'bots.lark.cancelQr': { sessionId: 'sess-1' },
        'bots.lark.connectManual': {
          botId: 'bot-scout',
          region: 'feishu',
          appId: APP_ID,
          appSecret: APP_SECRET
        },
        'bots.lark.completePairing': { appId: APP_ID },
        'bots.lark.checkApproval': { appId: APP_ID },
        'bots.lark.people': { appId: APP_ID, query: '' },
        'bots.lark.disconnect': { botId: 'bot-scout', appId: APP_ID },
        'bots.lark.exportDiagnostics': { appId: APP_ID },
        'bots.lark.postOwner': {
          callerSessionId: BOT_CHAT,
          text: 'nightly check is green',
          to: '@owner'
        }
      }
      // Every method states the input it takes: a new one that skips this map fails here.
      expect(Object.keys(sampleParams).sort()).toEqual(BOT_LARK_METHODS.map((m) => m.name).sort())
      for (const method of BOT_LARK_METHODS) {
        const res = await callMethod(method.name, sampleParams[method.name], ctx)
        // The proactive post answers the connector switch in its own result shape; the rest use lark_off.
        expect(res, method.name).toEqual(
          method.name === 'bots.lark.postOwner'
            ? { ok: false, refusal: 'connector_off' }
            : { ok: false, error: BOT_LARK_OFF }
        )
      }
    } finally {
      observeActiveTeamSession('/orca', profile.id, undefined)
    }
  })

  it('posts to the paired owner only from a bot chat on this host, never from another chat or a paired device', async () => {
    installBotChatSessions()
    const post = vi
      .spyOn(host, 'postToBotOwner')
      .mockResolvedValue({ ok: true, appId: APP_ID, chatId: 'oc_dm_ada' })
    expect(
      await callMethod(
        'bots.lark.postOwner',
        { callerSessionId: BOT_CHAT, text: 'nightly check is green', to: '@owner', appId: APP_ID },
        ctx
      )
    ).toEqual({ ok: true, appId: APP_ID, chatId: 'oc_dm_ada' })
    expect(post).toHaveBeenCalledWith({
      botId: 'bot-scout',
      text: 'nightly check is green',
      to: '@owner',
      appId: APP_ID
    })

    // A chat outside a bot's home, and a paired device (whose session ids name chats on another host).
    await expect(
      callMethod('bots.lark.postOwner', { callerSessionId: 'sess-elsewhere', text: 'hello' }, ctx)
    ).rejects.toThrow("Run this from a bot's chat.")
    await expect(
      callMethod(
        'bots.lark.postOwner',
        { callerSessionId: BOT_CHAT, text: 'hello' },
        { ...ctx, pairedDeviceId: 'device-phone' }
      )
    ).rejects.toThrow("Run this from a bot's chat.")
    expect(post).toHaveBeenCalledTimes(1)

    // The caller chat and non-empty text are required; the destination and app are named only when given.
    const method = BOT_LARK_METHODS.find((entry) => entry.name === 'bots.lark.postOwner')
    expect(method?.share).toBe('not-shared')
    expect(BotLarkPostOwner.safeParse({ text: 'hello' }).success).toBe(false)
    expect(BotLarkPostOwner.safeParse({ callerSessionId: BOT_CHAT, text: '   ' }).success).toBe(
      false
    )
    expect(BotLarkPostOwner.safeParse({ callerSessionId: BOT_CHAT, text: 'hello' }).success).toBe(
      true
    )
  })

  it('starts the Lark host on demand for a post, and refuses when it cannot start', async () => {
    installBotChatSessions()
    const posted: unknown[] = []
    const readyHost = {
      postToBotOwner: async (input: unknown) => {
        posted.push(input)
        return { ok: true, appId: APP_ID, chatId: 'oc_dm_ada' }
      }
    }
    const withLifecycle = (ensureStarted: () => Promise<unknown>): RpcContext =>
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the handler reads only these runtime ports.
      ({
        runtime: {
          larkHost: null,
          bots: { list: () => bots, assertEnabled: () => {} },
          larkHostLifecycle: {
            ensureStarted,
            startIfConfigured: async () => null,
            recoverWith: async () => ({ status: 'failed', reason: 'host_start_failed' }),
            credentialFilePath: () => ''
          }
        }
      }) as unknown as RpcContext

    // Not up yet: the lifecycle starts it, and the post goes through the host it returned.
    expect(
      await callMethod(
        'bots.lark.postOwner',
        { callerSessionId: BOT_CHAT, text: 'nightly check is green' },
        withLifecycle(async () => ({ status: 'ready', host: readyHost }))
      )
    ).toEqual({ ok: true, appId: APP_ID, chatId: 'oc_dm_ada' })
    expect(posted).toHaveLength(1)

    // A cached startup failure is retried, and reported rather than posted.
    const attempts: string[] = []
    const failed = await callMethod(
      'bots.lark.postOwner',
      { callerSessionId: BOT_CHAT, text: 'nightly check is green' },
      withLifecycle(async () => {
        attempts.push('start')
        return { status: 'failed', reason: 'credentials_unreadable' }
      })
    )
    expect(failed).toEqual({
      ok: false,
      refusal: 'connector_start_failed',
      error: 'credentials_unreadable'
    })
    expect(attempts).toEqual(['start'])
    expect(posted).toHaveLength(1)

    // Nothing to start and no host: the connector is off, with no post.
    const off = await callMethod(
      'bots.lark.postOwner',
      { callerSessionId: BOT_CHAT, text: 'nightly check is green' },
      withLifecycle(async () => ({ status: 'off' }))
    )
    expect(off).toEqual({ ok: false, refusal: 'connector_off' })
    expect(posted).toHaveLength(1)

    // An explicitly blank recipient is bad input, never "the owner".
    await expect(
      callMethod(
        'bots.lark.postOwner',
        { callerSessionId: BOT_CHAT, text: 'nightly check is green', to: '' },
        withLifecycle(async () => ({ status: 'ready', host: readyHost }))
      )
    ).rejects.toThrow('Name the owner to send to.')
    expect(posted).toHaveLength(1)
  })

  it('runs startQr, pollQr (pending -> domain_switched -> save retry -> connected) and cancelQr', async () => {
    let pollCalls = 0
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (_url, init) => {
      const form = new URLSearchParams(String(init?.body ?? ''))
      const action = form.get('action')
      if (action === 'init') {
        return jsonResponse({ ok: true })
      }
      if (action === 'begin') {
        return jsonResponse({
          device_code: 'dev_qr_001',
          verification_uri_complete: 'https://accounts.feishu.cn/app/reg?code=dev_qr_001',
          interval: 2,
          expires_in: 600
        })
      }
      if (action === 'poll') {
        pollCalls += 1
        if (pollCalls === 1) {
          return jsonResponse({ error: 'authorization_pending' }, 400)
        }
        if (pollCalls === 2) {
          return jsonResponse({
            error: 'authorization_pending',
            user_info: { tenant_brand: 'lark' }
          })
        }
        return jsonResponse({
          client_id: APP_ID_QR,
          client_secret: APP_SECRET,
          user_info: {
            open_id: 'ou_owner_maya',
            name: 'Maya Lin',
            tenant_brand: 'lark',
            tenant_name: 'Northstar Labs'
          }
        })
      }
      return jsonResponse({}, 404)
    })
    vi.spyOn(LarkRestClient.prototype, 'probeAccess').mockResolvedValue({
      status: 'connected',
      groupMsgStatus: 'active',
      botOpenId: 'ou_bot_scout',
      botName: 'Scout'
    })

    const started = await callMethod<{
      ok: boolean
      value?: { sessionId: string; region: string }
    }>('bots.lark.startQr', { botId: 'bot-scout', region: 'feishu' }, ctx)
    expect(started.ok).toBe(true)
    const sessionId = started.value!.sessionId

    expect(await callMethod('bots.lark.pollQr', { sessionId }, ctx)).toEqual({
      ok: true,
      value: { status: 'pending', region: 'feishu', nextIntervalSec: 2 }
    })
    expect(await callMethod('bots.lark.pollQr', { sessionId }, ctx)).toEqual({
      ok: true,
      value: { status: 'domain_switched', region: 'lark', nextIntervalSec: 2 }
    })

    // Save failure must preserve the QR session and completed credentials for retry (A1).
    vi.spyOn(store, 'saveApp').mockRejectedValueOnce(new Error('disk_busy'))
    const [failedSave, overlappingPoll] = await Promise.all([
      callMethod('bots.lark.pollQr', { sessionId }, ctx),
      callMethod('bots.lark.pollQr', { sessionId }, ctx)
    ])
    expect(failedSave).toEqual({ ok: false, error: 'disk_busy' })
    expect(overlappingPoll).toEqual(failedSave)
    expect(await store.getApp(APP_ID_QR)).toBeNull()

    // Next poll retries saveAndConnect without re-polling Feishu/Lark registration.
    const completed = await callMethod('bots.lark.pollQr', { sessionId }, ctx)
    expect(pollCalls).toBe(3)
    expect(completed).toMatchObject({
      ok: true,
      value: {
        status: 'connected',
        app: {
          appId: APP_ID_QR,
          region: 'lark',
          ownerOpenId: 'ou_owner_maya',
          ownerName: 'Maya Lin',
          tenantName: 'Northstar Labs'
        }
      }
    })
    expect(bots[0]?.larkApps).toEqual([
      expect.objectContaining({
        appId: APP_ID_QR,
        ownerName: 'Maya Lin',
        tenantName: 'Northstar Labs'
      })
    ])

    // cancelQr drops a pending session so subsequent pollQr returns expired.
    const started2 = await callMethod<{ ok: boolean; value?: { sessionId: string } }>(
      'bots.lark.startQr',
      { botId: 'bot-scout', region: 'lark' },
      ctx
    )
    const sessionId2 = started2.value!.sessionId
    expect(await callMethod('bots.lark.cancelQr', { sessionId: sessionId2 }, ctx)).toEqual({
      ok: true,
      value: undefined
    })
    expect(await callMethod('bots.lark.pollQr', { sessionId: sessionId2 }, ctx)).toEqual({
      ok: true,
      value: { status: 'expired' }
    })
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
      vi.spyOn(globalThis, 'fetch')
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
    vi.spyOn(globalThis, 'fetch')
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

  it('connects manually without extra tenant/contact scopes, retries failed WS connect, protects auth_error approval, and scopes disconnect', async () => {
    await host.start()

    vi.spyOn(LarkRestClient.prototype, 'probeAccess').mockResolvedValue({
      status: 'pending_admin',
      groupMsgStatus: 'pending_admin',
      botOpenId: 'ou_bot_scout',
      botName: 'Scout'
    })
    vi.spyOn(LarkRestClient.prototype, 'getApplicationCreator').mockResolvedValue({
      creatorId: 'ou_owner_maya'
    })
    const authedGetSpy = vi.spyOn(LarkRestClient.prototype, 'authedGet')

    // A3: initial WS connect error does not abort setup and retries with backoff.
    vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    const wsSpy = vi.spyOn(host.wsManager, 'connectApp')
    wsSpy.mockRejectedValueOnce(new Error('ws_blip')).mockResolvedValue(true)

    const connectRes = await callMethod(
      'bots.lark.connectManual',
      { botId: 'bot-scout', region: 'feishu', appId: APP_ID, appSecret: APP_SECRET },
      ctx
    )
    expect(connectRes).toMatchObject({
      ok: true,
      value: {
        status: 'pending_admin',
        app: {
          appId: APP_ID,
          region: 'feishu',
          ownerOpenId: 'ou_owner_maya'
        }
      }
    })
    expect(authedGetSpy).not.toHaveBeenCalled()
    await vi.waitFor(() => expect(wsSpy).toHaveBeenCalledTimes(2))

    stateStore.recordSeenPerson(APP_ID, 'ou_daniel', 'Daniel Cho', 1_700_000_000_000)
    stateStore.markMessageSeen(APP_ID, 'om_first_inbound', 1_700_000_005_000)
    const stateRes = await callMethod<{
      ok: boolean
      value?: { apps: { appId: string; lastInboundMessageAt?: number }[] }
    }>('bots.lark.state', null, ctx)
    expect(stateRes.ok).toBe(true)
    expect(stateRes.value?.apps.find((entry) => entry.appId === APP_ID)?.lastInboundMessageAt).toBe(
      1_700_000_005_000
    )

    vi.spyOn(LarkRestClient.prototype, 'listChats').mockResolvedValue({ items: [], hasMore: false })
    const peopleRes = await callMethod('bots.lark.people', { appId: APP_ID, query: 'dan' }, ctx)
    expect(peopleRes).toEqual({
      ok: true,
      value: { people: [{ openId: 'ou_daniel', name: 'Daniel Cho' }] }
    })

    // checkApproval does not overwrite groupMsgStatus on auth_error.
    vi.spyOn(LarkRestClient.prototype, 'probeAccess').mockResolvedValueOnce({
      status: 'auth_error',
      groupMsgStatus: 'unknown'
    })
    await callMethod('bots.lark.checkApproval', { appId: APP_ID }, ctx)
    expect((await store.getApp(APP_ID))?.groupMsgStatus).toBe('pending_admin')

    vi.spyOn(LarkRestClient.prototype, 'probeAccess').mockResolvedValueOnce({
      status: 'connected',
      groupMsgStatus: 'active',
      botOpenId: 'ou_bot_scout',
      botName: 'Scout'
    })
    expect(await callMethod('bots.lark.checkApproval', { appId: APP_ID }, ctx)).toEqual({
      ok: true,
      value: { status: 'connected', groupMsgStatus: 'active' }
    })

    const diagRes = await callMethod<{ ok: boolean; value?: { json: string } }>(
      'bots.lark.exportDiagnostics',
      { appId: APP_ID },
      ctx
    )
    const json = diagRes.value?.json ?? ''
    expect(json).toContain('cli_****0001')
    expect(json).not.toContain(APP_SECRET)
    expect(json).not.toContain(APP_ID)

    // disconnect rejects another botId and removes only this app's lark members on the right botId.
    expect(
      await callMethod('bots.lark.disconnect', { botId: 'bot-other', appId: APP_ID }, ctx)
    ).toEqual({ ok: false, error: 'app_not_found' })
    expect(
      await callMethod('bots.lark.disconnect', { botId: 'bot-scout', appId: APP_ID }, ctx)
    ).toEqual({ ok: true, value: undefined })
    expect(await store.getApp(APP_ID)).toBeNull()
    expect(bots[0]?.larkApps).toEqual([])
    expect(bots[0]?.members).toEqual([
      { source: 'lark', id: 'ou_priya', workspaceId: APP_ID_QR, label: 'Priya Nair' }
    ])
  })

  it('reports a failed bot-record cleanup on disconnect but tolerates a missing bot', async () => {
    await host.start()
    const update = vi.spyOn(ctx.runtime.bots, 'update')
    update.mockRejectedValueOnce(new Error('disk_busy'))
    await expect(
      callMethod('bots.lark.disconnect', { botId: 'bot-scout', appId: APP_ID_QR }, ctx)
    ).rejects.toThrow('disk_busy')
    update.mockRejectedValueOnce(new Error('bot_not_found'))
    expect(
      await callMethod('bots.lark.disconnect', { botId: 'bot-scout', appId: APP_ID_QR }, ctx)
    ).toEqual({ ok: true, value: undefined })
  })

  it('auto-mints a live pairing code when unpaired and re-mints if the router code clears', async () => {
    await host.start()

    vi.spyOn(LarkRestClient.prototype, 'probeAccess').mockResolvedValue({
      status: 'connected',
      groupMsgStatus: 'active',
      botOpenId: 'ou_bot_scout',
      botName: 'Scout'
    })
    vi.spyOn(LarkRestClient.prototype, 'getApplicationCreator').mockResolvedValue(null)
    vi.spyOn(LarkRestClient.prototype, 'authedGet').mockResolvedValue({})
    vi.spyOn(host.wsManager, 'connectApp').mockResolvedValue(true)

    const connected = await callMethod<{
      ok: boolean
      value?: { status: string; pairingCode?: string }
    }>(
      'bots.lark.connectManual',
      { botId: 'bot-scout', region: 'lark', appId: APP_ID, appSecret: APP_SECRET },
      ctx
    )
    expect(connected.ok).toBe(true)
    expect(connected.value?.status).toBe('pairing_needed')
    const initialCode = connected.value?.pairingCode
    expect(initialCode).toMatch(/^\d{6}$/)
    expect(host.router.getActivePairingCode(APP_ID)).toBe(initialCode)

    // Simulating expiry/restart clearing router memory: bots.lark.state mints a fresh active code.
    host.router.clearPairingCode(APP_ID)
    const refreshed = await callMethod<{
      ok: boolean
      value?: { apps: { appId: string; pairingCode?: string }[] }
    }>('bots.lark.state', null, ctx)
    const liveCode = refreshed.value?.apps.find((entry) => entry.appId === APP_ID)?.pairingCode
    expect(liveCode).toMatch(/^\d{6}$/)
    expect(host.router.getActivePairingCode(APP_ID)).toBe(liveCode)
  })

  it('returns refreshed Lark app name through FakeLarkServer manual pairing', async () => {
    const server = new FakeLarkServer()
    server.registerApp({
      appId: APP_ID,
      appSecret: APP_SECRET,
      botOpenId: 'ou_bot_larkscout',
      botName: '',
      activateStatus: 1,
      groupMsgMissing: true
    })
    await server.start()
    const liveHost = new LarkHostService({
      userDataPath: tmpDir,
      credentialStore: store,
      stateStore,
      getBots: () => bots,
      seam: () => null,
      host: () => ({}),
      domainOverride: server.baseUrl,
      connectRetryBaseMs: 25
    })
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: minimal RpcContext wired to live LarkHostService + FakeLarkServer
    const liveCtx = {
      runtime: {
        larkHost: liveHost,
        bots: ctx.runtime.bots
      }
    } as unknown as RpcContext
    try {
      await liveHost.start()
      const connected = await callMethod<{
        ok: boolean
        value?: { status: string; pairingCode?: string; app: { botName?: string } }
      }>(
        'bots.lark.connectManual',
        { botId: 'bot-scout', region: 'lark', appId: APP_ID, appSecret: APP_SECRET },
        liveCtx
      )
      expect(connected.ok).toBe(true)
      expect(connected.value?.status).toBe('pairing_needed')
      expect(connected.value?.app.botName).toBeUndefined()
      await server.waitForClient(APP_ID)

      // Publish app version as LarkScout, then send `pair <code>` over real WS.
      server.registerApp({
        appId: APP_ID,
        appSecret: APP_SECRET,
        botOpenId: 'ou_bot_larkscout',
        botName: 'LarkScout',
        activateStatus: 2,
        groupMsgMissing: false,
        chats: [{ chatId: 'oc_group_1', name: 'Ops', members: [] }]
      })
      await server.pushEvent(APP_ID, 'im.message.receive_v1', {
        sender: { sender_id: { open_id: 'ou_owner_maya' }, sender_type: 'user' },
        message: {
          message_id: 'om_pair_live',
          chat_id: 'oc_dm_maya',
          chat_type: 'p2p',
          message_type: 'text',
          content: JSON.stringify({ text: `pair ${connected.value?.pairingCode}` })
        }
      })
      await vi.waitFor(() =>
        expect(server.ops.some((op) => op.content?.includes('Owner linked.'))).toBe(true)
      )

      const paired = await callMethod<{
        ok: boolean
        value?: {
          paired: boolean
          ownerOpenId?: string
          app?: { appId: string; botName?: string; ownerOpenId?: string }
        }
      }>('bots.lark.completePairing', { appId: APP_ID }, liveCtx)
      expect(paired).toMatchObject({
        ok: true,
        value: {
          paired: true,
          ownerOpenId: 'ou_owner_maya',
          app: {
            appId: APP_ID,
            botName: 'LarkScout',
            ownerOpenId: 'ou_owner_maya',
            groupMsgStatus: 'active'
          }
        }
      })
    } finally {
      liveHost.stop()
      await stateStore.flush()
      await server.close()
    }
  })
})
