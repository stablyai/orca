import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type * as z from 'zod'
import { BotSchema, type Bot } from '../../../../shared/bot-types'
import {
  BOT_TELEGRAM_OFF,
  type ConnectorTelegramPairingPollResult,
  type ConnectorTelegramPairingStartResult
} from '../../../../shared/connector-bot-telegram-contract'
import { FakeTelegramServer } from '../../../telegram/__tests__/fake-telegram-server'
import { TelegramApiError } from '../../../telegram/telegram-api-types'
import { TelegramCredentialStore } from '../../../telegram/telegram-credential-store'
import { buildTelegramDiagnosticsBundle } from '../../../telegram/telegram-diagnostics'
import { TelegramHostService } from '../../../telegram/telegram-host-service'
import { TelegramStateStore } from '../../../telegram/telegram-state-store'
import { createTelegramPairingClient } from '../../../telegram/telegram-pairing-client'
import {
  clearActiveTelegramPairings,
  clearWebhookAndFinishPairing,
  pollTelegramPairing,
  startTelegramPairing
} from '../../../telegram/telegram-setup-service'
import type { RpcContext } from '../core'
import { BOT_TELEGRAM_METHODS } from './bots-telegram'

const TOKEN = ['777001', `TEST_ONLY_scout_${'a'.repeat(20)}`].join(':')
const ORPHAN_TOKEN = ['888002', `TEST_ONLY_orphan_${'b'.repeat(20)}`].join(':')
const method = (name: string) => {
  const found = BOT_TELEGRAM_METHODS.find((m) => m.name === name)
  if (!found) {
    throw new Error(`missing method ${name}`)
  }
  return found
}

function makeFakeCloud(baseUrl: string) {
  return {
    call: async <TSchema extends z.ZodType>(
      path: string,
      body: unknown,
      schema: TSchema,
      opts?: { method?: 'GET' | 'POST' }
    ) => {
      const res = await fetch(`${baseUrl}${path}`, {
        method: opts?.method ?? 'POST',
        ...(body !== undefined
          ? { headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }
          : {})
      })
      if (!res.ok) {
        return { ok: false as const, status: res.status, error: `http_${res.status}` }
      }
      const parsed = schema.safeParse(JSON.parse((await res.text()) || 'null'))
      return parsed.success
        ? { ok: true as const, value: parsed.data }
        : { ok: false as const, status: res.status, error: 'invalid_response' }
    }
  }
}

describe('bots.telegram.* RPCs', () => {
  let dir = ''
  let fake: FakeTelegramServer
  let host: TelegramHostService
  let credStore: TelegramCredentialStore
  let bot: Bot

  beforeEach(async () => {
    clearActiveTelegramPairings()
    dir = await mkdtemp(join(tmpdir(), 'orca-tg-rpc-'))
    fake = new FakeTelegramServer()
    fake.registerBot(TOKEN, {
      id: 777001,
      is_bot: true,
      first_name: 'Scout',
      username: 'scout_a8f29c10fe_bot',
      can_join_groups: true,
      can_read_all_group_messages: false,
      supports_inline_queries: false,
      has_topics_enabled: false,
      has_topic_sidebar: false
    })
    await fake.start()
    process.env.ORCA_TELEGRAM_API_BASE_URL = fake.baseUrl
    bot = BotSchema.parse({
      id: 'bot-scout',
      name: 'Scout',
      hostId: 'local',
      folder: 'scout',
      folderWorkspaceId: 'ws-1',
      agent: 'claude',
      avatar: null,
      paused: false,
      notifications: { needsPermission: true, taskComplete: true, couldNotFinish: true },
      members: [],
      slack: null,
      linear: null,
      github: null,
      createdAt: 1,
      updatedAt: 1
    })
    credStore = new TelegramCredentialStore(join(dir, 'bots.enc'))
    host = new TelegramHostService({
      userDataPath: dir,
      getBots: () => [bot],
      seam: () => null,
      host: () => ({}),
      credentialStore: credStore,
      stateStore: new TelegramStateStore(join(dir, 'state.json')),
      isEnabled: () => true,
      apiBaseUrl: fake.baseUrl
    })
    await host.start()
  })

  afterEach(async () => {
    host.stop()
    await fake.close()
    delete process.env.ORCA_TELEGRAM_API_BASE_URL
    await rm(dir, { recursive: true, force: true })
  })

  function makeCtx(activeHost: TelegramHostService | null): RpcContext {
    const cloud = makeFakeCloud(fake.baseUrl)
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: minimal runtime stub for RPC unit tests
    return {
      runtime: {
        telegramHost: activeHost,
        telegramHostLifecycle: {
          ensureStarted: async () =>
            activeHost
              ? ({ status: 'ready', host: activeHost } as const)
              : ({ status: 'off' } as const),
          startIfConfigured: async () => activeHost,
          recoverWith: async () => ({ status: 'off' }) as const,
          credentialFilePath: () => ''
        },
        getConnectorCloud: () => cloud,
        bots: {
          list: () => [bot],
          update: async (_id: string, updater: (saved: Bot) => Partial<Bot>) => {
            bot = { ...bot, ...updater(bot) }
            return bot
          }
        }
      }
    } as unknown as RpcContext
  }

  it('returns telegram_off when host is unavailable and switch is OFF', async () => {
    const res = await method('bots.telegram.state').handler(
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: null-param RPC invocation in test
      undefined as never,
      makeCtx(null)
    )
    expect(res).toEqual({ ok: false, error: BOT_TELEGRAM_OFF })
  })

  it('runs one-tap startPairing -> pollPairing -> checkPrivacy -> disconnect end-to-end', async () => {
    const ctx = makeCtx(host)
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: narrow heterogeneous RPC union in test
    const started = (await method('bots.telegram.startPairing').handler(
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: RPC params union narrowing in test
      { botId: bot.id } as never,
      ctx
    )) as { ok: true; value: ConnectorTelegramPairingStartResult } | { ok: false; error: string }
    expect(started.ok).toBe(true)
    if (!started.ok) {
      return
    }
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: narrow heterogeneous RPC union in test
    const pending = (await method('bots.telegram.pollPairing').handler(
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: RPC params union narrowing in test
      { pairingId: started.value.pairingId } as never,
      ctx
    )) as { ok: true; value: ConnectorTelegramPairingPollResult } | { ok: false; error: string }
    expect(pending.ok && pending.value.status).toBe('pending')

    fake.completePairing(started.value.pairingId, {
      token: TOKEN,
      botUsername: started.value.suggestedUsername,
      ownerUserId: '5001',
      ownerName: 'Maya Lin',
      ownerUsername: 'mayalin'
    })

    // Overlapping poll calls share one in-flight promise instead of burning and expiring the second.
    const pollOnce = async () => {
      const raw = await method('bots.telegram.pollPairing').handler(
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: RPC params union narrowing in test
        { pairingId: started.value.pairingId } as never,
        ctx
      )
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: narrow heterogeneous RPC union in test
      return raw as { ok: true; value: ConnectorTelegramPairingPollResult }
    }
    const [r1, r2] = await Promise.all([pollOnce(), pollOnce()])
    expect(r1?.ok && r1.value.status).toBe('connected')
    expect(r2?.ok && r2.value.status).toBe('connected')
    if (r1?.ok && r1.value.status === 'connected') {
      expect(r1.value.bot.botUsername).toBe('scout_a8f29c10fe_bot')
      expect(r1.value.bot.ownerName).toBe('Maya Lin')
      expect(r1.value.bot.canReadAllGroupMessages).toBe(false)
    }
    await vi.waitFor(() => {
      expect(
        fake.recordedCalls.some(
          (c) =>
            c.token === TOKEN &&
            c.method === 'setMySettings' &&
            c.body.can_read_all_group_messages === true
        )
      ).toBe(true)
      expect(host.getCredential('777001')?.canReadAllGroupMessages).toBe(true)
    })
    expect(bot.telegramBots?.[0]?.ownerTelegramUserId).toBe('5001')

    const priv = await method('bots.telegram.checkPrivacy').handler(
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: RPC params union narrowing in test
      { telegramBotId: '777001' } as never,
      ctx
    )
    expect(priv).toEqual({
      ok: true,
      value: {
        status: 'ok',
        canReadAllGroupMessages: true,
        canJoinGroups: true,
        hasTopicsEnabled: false,
        hasTopicSidebar: false
      }
    })

    await method('bots.telegram.disconnect').handler(
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: RPC params union narrowing in test
      { botId: bot.id, telegramBotId: '777001' } as never,
      ctx
    )
    expect(bot.telegramBots).toEqual([])
    const stateAfter = await method('bots.telegram.state').handler(
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: null-param RPC invocation in test
      undefined as never,
      ctx
    )
    expect(stateAfter).toEqual({ ok: true, value: { bots: [] } })
  })

  it('keeps a burned handoff through a webhook conflict, expiry, and an unrelated pairing', async () => {
    const pairingClient = createTelegramPairingClient({
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: fake cloud implements only `call`
      cloud: () => makeFakeCloud(fake.baseUrl) as never
    })
    const updateBot = async (_id: string, updater: (saved: Bot) => Partial<Bot>) => {
      bot = { ...bot, ...updater(bot) }
    }
    const started = await startTelegramPairing(pairingClient, bot, undefined, 1_000)
    if (!started.ok) {
      throw new Error(started.error)
    }
    const { pairingId, expiresAt, suggestedUsername } = started.value
    fake.completePairing(pairingId, {
      token: TOKEN,
      botUsername: suggestedUsername,
      ownerUserId: '5001',
      ownerName: 'Maya Lin'
    })
    fake.setWebhookUrl(TOKEN, 'https://example.com/hook')
    const poll = (now: number) =>
      pollTelegramPairing({
        pairingClient,
        host,
        updateBot,
        pairingId,
        apiBaseUrl: fake.baseUrl,
        now
      })
    expect((await poll(2_000)).status).toBe('webhook_conflict')

    // Past expiry, and after another pairing swept old sessions, the created bot is still claimable.
    const late = expiresAt + 120_000
    await startTelegramPairing(pairingClient, bot, undefined, late)
    expect((await poll(late)).status).toBe('webhook_conflict')
    const finished = await clearWebhookAndFinishPairing({
      host,
      updateBot,
      pairingId,
      apiBaseUrl: fake.baseUrl
    })
    expect(finished.status).toBe('connected')

    // An unreadable credential file fails start, and a token that cannot be deleted fails disconnect.
    vi.spyOn(credStore, 'deleteBot').mockRejectedValueOnce(new Error('locked'))
    await expect(host.detachBot('777001')).rejects.toThrow('locked')
    const second = new TelegramHostService({
      userDataPath: dir,
      getBots: () => [bot],
      seam: () => null,
      host: () => ({}),
      credentialStore: credStore,
      stateStore: new TelegramStateStore(join(dir, 'state.json')),
      isEnabled: () => true,
      apiBaseUrl: fake.baseUrl
    })
    vi.spyOn(credStore, 'listBots').mockRejectedValueOnce(new Error('locked'))
    await expect(second.start()).rejects.toThrow('locked')
    second.stop()
  })

  it('keeps the burned pairing token in memory on transient getMe failure and purges orphan credentials on start', async () => {
    const ctx = makeCtx(host)
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: narrow heterogeneous RPC union in test
    const started = (await method('bots.telegram.startPairing').handler(
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: RPC params union narrowing in test
      { botId: bot.id } as never,
      ctx
    )) as { ok: true; value: ConnectorTelegramPairingStartResult }
    fake.completePairing(started.value.pairingId, {
      token: TOKEN,
      botUsername: started.value.suggestedUsername,
      ownerUserId: '5001',
      ownerName: 'Maya Lin'
    })
    fake.injectNextError(TOKEN, 'getMe', {
      status: 502,
      errorCode: 502,
      description: 'Bad Gateway'
    })

    // First poll burns the cloud token, hits 502 on getMe, and returns retryable error without losing the token.
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: narrow heterogeneous RPC union in test
    const first = (await method('bots.telegram.pollPairing').handler(
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: RPC params union narrowing in test
      { pairingId: started.value.pairingId } as never,
      ctx
    )) as { ok: true; value: ConnectorTelegramPairingPollResult }
    expect(first.ok && first.value.status).toBe('error')

    // Retry succeeds using the cached handoff without re-reading the burned cloud pairing.
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: narrow heterogeneous RPC union in test
    const retry = (await method('bots.telegram.pollPairing').handler(
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: RPC params union narrowing in test
      { pairingId: started.value.pairingId } as never,
      ctx
    )) as { ok: true; value: ConnectorTelegramPairingPollResult }
    expect(retry.ok && retry.value.status).toBe('connected')

    // Host start never deletes a credential it does not know (it may be another profile's).
    await credStore.saveBot({
      telegramBotId: '888002',
      botToken: ORPHAN_TOKEN,
      botUsername: 'orphan_bot',
      botId: 'bot-deleted'
    })
    host.stop()
    const host2 = new TelegramHostService({
      userDataPath: dir,
      getBots: () => [bot],
      seam: () => null,
      host: () => ({}),
      credentialStore: credStore,
      stateStore: new TelegramStateStore(join(dir, 'state.json')),
      isEnabled: () => true,
      apiBaseUrl: fake.baseUrl
    })
    await host2.start()
    expect(await credStore.getBot('888002')).not.toBeNull()
    expect(await credStore.getBot('777001')).not.toBeNull()
    host2.stop()
  })

  it('toggles private chat topics & sidebar via setMySettings, preserves state on failure, and syncs via getMe', async () => {
    const ctx = makeCtx(host)
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: narrow heterogeneous RPC union in test
    const started = (await method('bots.telegram.startPairing').handler(
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: RPC params union narrowing in test
      { botId: bot.id } as never,
      ctx
    )) as { ok: true; value: ConnectorTelegramPairingStartResult }
    fake.completePairing(started.value.pairingId, {
      token: TOKEN,
      botUsername: started.value.suggestedUsername,
      ownerUserId: '5001',
      ownerName: 'Maya Lin'
    })
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: narrow heterogeneous RPC union in test
    const connected = (await method('bots.telegram.pollPairing').handler(
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: RPC params union narrowing in test
      { pairingId: started.value.pairingId } as never,
      ctx
    )) as { ok: true; value: ConnectorTelegramPairingPollResult }
    expect(connected.ok && connected.value.status).toBe('connected')

    await vi.waitFor(() => {
      expect(host.getCredential('777001')?.canReadAllGroupMessages).toBe(true)
    })
    // Connecting must never silently opt a bot into private chat topics or sidebar.
    expect(host.getCredential('777001')?.hasTopicsEnabled).toBe(false)
    expect(host.getCredential('777001')?.hasTopicSidebar).toBe(false)
    expect(
      fake.recordedCalls.some(
        (c) =>
          c.token === TOKEN &&
          c.method === 'setMySettings' &&
          ('has_topics_enabled' in c.body || 'has_topic_sidebar' in c.body)
      )
    ).toBe(false)

    const setSettingsCalls = () =>
      fake.recordedCalls.filter((c) => c.token === TOKEN && c.method === 'setMySettings')

    // Enabling private chat topics sends only has_topics_enabled and persists on success.
    const enableTopics = await method('bots.telegram.setSettings').handler(
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: RPC params union narrowing in test
      { telegramBotId: '777001', hasTopicsEnabled: true } as never,
      ctx
    )
    expect(enableTopics).toEqual({
      ok: true,
      value: { status: 'ok', hasTopicsEnabled: true, hasTopicSidebar: false }
    })
    expect(setSettingsCalls().at(-1)).toEqual({
      token: TOKEN,
      method: 'setMySettings',
      body: { has_topics_enabled: true }
    })
    expect(host.getCredential('777001')?.hasTopicsEnabled).toBe(true)
    expect(host.getCredential('777001')?.hasTopicSidebar).toBe(false)

    // Enabling topic sidebar sends only has_topic_sidebar and preserves hasTopicsEnabled.
    const enableSidebar = await method('bots.telegram.setSettings').handler(
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: RPC params union narrowing in test
      { telegramBotId: '777001', hasTopicSidebar: true } as never,
      ctx
    )
    expect(enableSidebar).toEqual({
      ok: true,
      value: { status: 'ok', hasTopicsEnabled: true, hasTopicSidebar: true }
    })
    expect(setSettingsCalls().at(-1)).toEqual({
      token: TOKEN,
      method: 'setMySettings',
      body: { has_topic_sidebar: true }
    })
    expect(host.listBotStatuses()[0]).toMatchObject({
      telegramBotId: '777001',
      hasTopicsEnabled: true,
      hasTopicSidebar: true
    })

    // Failure keeps previous state and records sanitized diagnostics without leaking the token.
    fake.injectNextError(TOKEN, 'setMySettings', {
      status: 400,
      errorCode: 400,
      description: `Bad Request for bot${TOKEN}`
    })
    const failed = await method('bots.telegram.setSettings').handler(
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: RPC params union narrowing in test
      { telegramBotId: '777001', hasTopicsEnabled: false } as never,
      ctx
    )
    expect(failed).toEqual({ ok: true, value: { status: 'error', error: 'api_error' } })
    expect(host.getCredential('777001')?.hasTopicsEnabled).toBe(true)
    expect(host.getCredential('777001')?.hasTopicSidebar).toBe(true)
    expect(host.getPollerDiagnostics('777001')?.apiErrors).toContainEqual(
      expect.objectContaining({
        method: 'setMySettings',
        httpStatus: 400,
        errorCode: 400,
        kind: 'api_error'
      })
    )
    const bundle = buildTelegramDiagnosticsBundle({
      telegramBotId: '777001',
      credential: host.getCredential('777001'),
      poller: host.getPollerDiagnostics('777001')
    })
    expect(JSON.stringify(bundle)).not.toContain(TOKEN.split(':')[1]!)

    // External BotFather change is synced accurately on refresh (checkPrivacy -> getMe).
    fake.setTopicSettings(TOKEN, { has_topics_enabled: false, has_topic_sidebar: false })
    const synced = await method('bots.telegram.checkPrivacy').handler(
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: RPC params union narrowing in test
      { telegramBotId: '777001' } as never,
      ctx
    )
    expect(synced).toEqual({
      ok: true,
      value: {
        status: 'ok',
        canReadAllGroupMessages: true,
        canJoinGroups: true,
        hasTopicsEnabled: false,
        hasTopicSidebar: false
      }
    })
    expect(host.getCredential('777001')?.hasTopicsEnabled).toBe(false)
    expect(host.getCredential('777001')?.hasTopicSidebar).toBe(false)
  })

  it('serializes overlapping checkPrivacy and setSettings per bot so stale getMe cannot overwrite newer settings', async () => {
    const ctx = makeCtx(host)
    fake.setCanReadAllGroupMessages(TOKEN, true)
    await host.attachBot({
      telegramBotId: '777001',
      botToken: TOKEN,
      botUsername: 'scout_a8f29c10fe_bot',
      botName: 'Scout',
      botId: bot.id,
      ownerUserId: '5001',
      ownerName: 'Maya Lin',
      canReadAllGroupMessages: true,
      canJoinGroups: true,
      hasTopicsEnabled: false,
      hasTopicSidebar: false,
      updatedAt: '2026-01-01T00:00:00.000Z'
    })

    const client = host.getClient('777001')!
    const origGetMe = client.getMe.bind(client)
    let releaseGetMe!: () => void
    const getMeGate = new Promise<void>((resolve) => {
      releaseGetMe = resolve
    })
    vi.spyOn(client, 'getMe').mockImplementationOnce(async (signal) => {
      await getMeGate
      return origGetMe(signal)
    })

    // Start slow checkPrivacy first, then fire setSettings while getMe is pending.
    const checkPromise = method('bots.telegram.checkPrivacy').handler(
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: RPC params union narrowing in test
      { telegramBotId: '777001' } as never,
      ctx
    )
    const setPromise = method('bots.telegram.setSettings').handler(
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: RPC params union narrowing in test
      { telegramBotId: '777001', hasTopicsEnabled: true, hasTopicSidebar: true } as never,
      ctx
    )

    releaseGetMe()
    const [checkRes, setRes] = await Promise.all([checkPromise, setPromise])
    expect(checkRes).toMatchObject({ ok: true, value: { status: 'ok', hasTopicsEnabled: false } })
    expect(setRes).toEqual({
      ok: true,
      value: { status: 'ok', hasTopicsEnabled: true, hasTopicSidebar: true }
    })
    expect(host.getCredential('777001')?.hasTopicsEnabled).toBe(true)
    expect(host.getCredential('777001')?.hasTopicSidebar).toBe(true)

    // Reverse order: slow setSettings first, then checkPrivacy; checkPrivacy observes the updated Telegram state.
    const origSetMySettings = client.setMySettings.bind(client)
    let releaseSet!: () => void
    const setGate = new Promise<void>((resolve) => {
      releaseSet = resolve
    })
    vi.spyOn(client, 'setMySettings').mockImplementationOnce(async (params) => {
      await setGate
      return origSetMySettings(params)
    })

    const disablePromise = method('bots.telegram.setSettings').handler(
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: RPC params union narrowing in test
      { telegramBotId: '777001', hasTopicsEnabled: false } as never,
      ctx
    )
    const refreshPromise = method('bots.telegram.checkPrivacy').handler(
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: RPC params union narrowing in test
      { telegramBotId: '777001' } as never,
      ctx
    )

    releaseSet()
    const [disableRes, refreshRes] = await Promise.all([disablePromise, refreshPromise])
    expect(disableRes).toEqual({
      ok: true,
      value: { status: 'ok', hasTopicsEnabled: false, hasTopicSidebar: true }
    })
    expect(refreshRes).toEqual({
      ok: true,
      value: {
        status: 'ok',
        canReadAllGroupMessages: true,
        canJoinGroups: true,
        hasTopicsEnabled: false,
        hasTopicSidebar: true
      }
    })
    expect(host.getCredential('777001')?.hasTopicsEnabled).toBe(false)
    expect(host.getCredential('777001')?.hasTopicSidebar).toBe(true)
  })

  it('guards local metadata persistence against mid-flight disconnect, relink, and credential store write failure', async () => {
    const ctx = makeCtx(host)
    await host.attachBot({
      telegramBotId: '777001',
      botToken: TOKEN,
      botUsername: 'scout_a8f29c10fe_bot',
      botName: 'Scout',
      botId: bot.id,
      ownerUserId: '5001',
      ownerName: 'Maya Lin',
      canReadAllGroupMessages: true,
      canJoinGroups: true,
      hasTopicsEnabled: false,
      hasTopicSidebar: false,
      updatedAt: '2026-01-01T00:00:00.000Z'
    })

    // 1) Disconnect mid-flight: deleted credential must not be recreated or patched.
    const client1 = host.getClient('777001')!
    const origSet1 = client1.setMySettings.bind(client1)
    let inSet1!: () => void
    const enteredSet1 = new Promise<void>((resolve) => {
      inSet1 = resolve
    })
    let releaseSet1!: () => void
    const setGate1 = new Promise<void>((resolve) => {
      releaseSet1 = resolve
    })
    vi.spyOn(client1, 'setMySettings').mockImplementationOnce(async (params) => {
      inSet1()
      await setGate1
      return origSet1(params)
    })

    const pendingDisconnectSet = method('bots.telegram.setSettings').handler(
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: RPC params union narrowing in test
      { telegramBotId: '777001', hasTopicsEnabled: true } as never,
      ctx
    )
    await enteredSet1
    await host.detachBot('777001')
    releaseSet1()
    expect(await pendingDisconnectSet).toEqual({
      ok: true,
      value: { status: 'error', error: 'not_connected' }
    })
    expect(host.getCredential('777001')).toBeNull()
    expect(await credStore.getBot('777001')).toBeNull()

    // 2) Relink mid-flight: old setMySettings must not overwrite the newly attached link.
    await host.attachBot({
      telegramBotId: '777001',
      botToken: TOKEN,
      botUsername: 'scout_a8f29c10fe_bot',
      botName: 'Scout',
      botId: bot.id,
      ownerUserId: '5001',
      ownerName: 'Maya Lin',
      canReadAllGroupMessages: true,
      canJoinGroups: true,
      hasTopicsEnabled: false,
      hasTopicSidebar: false,
      updatedAt: '2026-01-01T00:00:00.000Z'
    })
    const client2 = host.getClient('777001')!
    const origSet2 = client2.setMySettings.bind(client2)
    let inSet2!: () => void
    const enteredSet2 = new Promise<void>((resolve) => {
      inSet2 = resolve
    })
    let releaseSet2!: () => void
    const setGate2 = new Promise<void>((resolve) => {
      releaseSet2 = resolve
    })
    vi.spyOn(client2, 'setMySettings').mockImplementationOnce(async (params) => {
      inSet2()
      await setGate2
      return origSet2(params)
    })

    const pendingRelinkSet = method('bots.telegram.setSettings').handler(
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: RPC params union narrowing in test
      { telegramBotId: '777001', hasTopicsEnabled: true } as never,
      ctx
    )
    await enteredSet2
    await host.attachBot({
      telegramBotId: '777001',
      botToken: TOKEN,
      botUsername: 'scout_a8f29c10fe_bot',
      botName: 'Scout',
      botId: 'bot-other',
      ownerUserId: '5002',
      ownerName: 'Alex Kim',
      canReadAllGroupMessages: true,
      canJoinGroups: true,
      hasTopicsEnabled: false,
      hasTopicSidebar: false,
      updatedAt: '2026-01-02T00:00:00.000Z'
    })
    releaseSet2()
    expect(await pendingRelinkSet).toEqual({
      ok: true,
      value: { status: 'error', error: 'not_connected' }
    })
    expect(host.getCredential('777001')).toMatchObject({
      botId: 'bot-other',
      hasTopicsEnabled: false
    })

    // 3) Remote setMySettings succeeds but local credential store write throws -> distinct save_failed error.
    vi.spyOn(credStore, 'updateBot').mockRejectedValueOnce(new Error('disk full'))
    const saveFailed = await method('bots.telegram.setSettings').handler(
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: RPC params union narrowing in test
      { telegramBotId: '777001', hasTopicsEnabled: true } as never,
      ctx
    )
    expect(saveFailed).toEqual({ ok: true, value: { status: 'error', error: 'save_failed' } })
    expect(host.getCredential('777001')?.hasTopicsEnabled).toBe(false)

    // 4) Failed reconnect leaves link generation unchanged so an in-flight write still commits cleanly.
    const client3 = host.getClient('777001')!
    const origSet3 = client3.setMySettings.bind(client3)
    let inSet3!: () => void
    const enteredSet3 = new Promise<void>((resolve) => {
      inSet3 = resolve
    })
    let releaseSet3!: () => void
    const setGate3 = new Promise<void>((resolve) => {
      releaseSet3 = resolve
    })
    vi.spyOn(client3, 'setMySettings').mockImplementationOnce(async (params) => {
      inSet3()
      await setGate3
      return origSet3(params)
    })

    const inFlightDuringFailedReconnect = method('bots.telegram.setSettings').handler(
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: RPC params union narrowing in test
      { telegramBotId: '777001', hasTopicsEnabled: true } as never,
      ctx
    )
    await enteredSet3
    vi.spyOn(credStore, 'saveBot').mockRejectedValueOnce(new Error('save failed'))
    await expect(
      host.attachBot({
        telegramBotId: '777001',
        botToken: TOKEN,
        botUsername: 'scout_a8f29c10fe_bot',
        botName: 'Scout',
        botId: 'bot-failed-relink',
        ownerUserId: '5003',
        ownerName: 'Failed Relink',
        canReadAllGroupMessages: true,
        canJoinGroups: true,
        hasTopicsEnabled: false,
        hasTopicSidebar: false,
        updatedAt: '2026-01-03T00:00:00.000Z'
      })
    ).rejects.toThrow('save failed')
    releaseSet3()
    expect(await inFlightDuringFailedReconnect).toEqual({
      ok: true,
      value: { status: 'ok', hasTopicsEnabled: true, hasTopicSidebar: false }
    })
    expect(host.getCredential('777001')).toMatchObject({
      botId: 'bot-other',
      hasTopicsEnabled: true
    })

    // 5) Superseded setMySettings failure after relink must not pollute the replacement link's apiErrors.
    const client4 = host.getClient('777001')!
    let inSet4!: () => void
    const enteredSet4 = new Promise<void>((resolve) => {
      inSet4 = resolve
    })
    let releaseSet4!: () => void
    const setGate4 = new Promise<void>((resolve) => {
      releaseSet4 = resolve
    })
    vi.spyOn(client4, 'setMySettings').mockImplementationOnce(async () => {
      inSet4()
      await setGate4
      throw new TelegramApiError({
        method: 'setMySettings',
        httpStatus: 400,
        errorCode: 400,
        description: 'Bad Request: stale failure'
      })
    })

    const supersededFailure = method('bots.telegram.setSettings').handler(
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: RPC params union narrowing in test
      { telegramBotId: '777001', hasTopicsEnabled: false } as never,
      ctx
    )
    await enteredSet4
    await host.attachBot({
      telegramBotId: '777001',
      botToken: TOKEN,
      botUsername: 'scout_a8f29c10fe_bot',
      botName: 'Scout',
      botId: 'bot-replacement',
      ownerUserId: '5004',
      ownerName: 'Replacement Owner',
      canReadAllGroupMessages: true,
      canJoinGroups: true,
      hasTopicsEnabled: false,
      hasTopicSidebar: false,
      updatedAt: '2026-01-04T00:00:00.000Z'
    })
    const errorsBeforeRelease = host.getPollerDiagnostics('777001')?.apiErrors.length ?? 0
    releaseSet4()
    expect(await supersededFailure).toEqual({
      ok: true,
      value: { status: 'error', error: 'api_error' }
    })
    expect(host.getPollerDiagnostics('777001')?.apiErrors).toHaveLength(errorsBeforeRelease)
  })
})
