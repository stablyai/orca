import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type * as z from 'zod'
import { BotSchema, type Bot } from '../../../../shared/bot-types'
import {
  createOrcaSessionId,
  formatOrcaSessionAddress
} from '../../../../shared/agent-session/identity/orca-session-address'
import { folderWorkspaceKey } from '../../../../shared/workspace/identity/workspace-scope'
import {
  BOT_TELEGRAM_OFF,
  type ConnectorTelegramPairingPollResult,
  type ConnectorTelegramPairingStartResult
} from '../../../../shared/connector-bot-telegram-contract'
import { FakeTelegramServer } from '../../../telegram/__tests__/fake-telegram-server'
import { TelegramCredentialStore } from '../../../telegram/telegram-credential-store'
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
      supports_inline_queries: false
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

  function makeCtx(
    activeHost: TelegramHostService | null,
    cloud: ReturnType<typeof makeFakeCloud> | null = makeFakeCloud(fake.baseUrl)
  ): RpcContext {
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: minimal runtime stub for RPC unit tests
    return {
      runtime: {
        telegramHost: activeHost,
        ensureTelegramHost: async () => activeHost,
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
        canReadAllGroupMessages: false,
        canJoinGroups: true,
        hasTopicsEnabled: false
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
    const started = await startTelegramPairing(pairingClient, bot.id, bot.name, 1_000)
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
    await startTelegramPairing(pairingClient, bot.id, bot.name, late)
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

  it('connects directly with a BotFather token without Orca Cloud and enforces allowlist on bots.telegram.send', async () => {
    const cloudFreeCtx = makeCtx(host, null)

    fake.setWebhookUrl(TOKEN, 'https://stale.example.test/hook')
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: narrow heterogeneous RPC union in test
    const conflict = (await method('bots.telegram.connect').handler(
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: RPC params union narrowing in test
      {
        botId: bot.id,
        token: TOKEN,
        ownerUserId: '5001',
        ownerName: 'Maya Lin',
        allowedUsers: [{ userId: '6002', name: 'Alex' }]
      } as never,
      cloudFreeCtx
    )) as { ok: true; value: { status: string; webhookUrl?: string } }
    expect(conflict).toEqual({
      ok: true,
      value: { status: 'webhook_conflict', webhookUrl: 'https://stale.example.test/hook' }
    })

    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: narrow heterogeneous RPC union in test
    const connected = (await method('bots.telegram.connect').handler(
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: RPC params union narrowing in test
      {
        botId: bot.id,
        token: TOKEN,
        ownerUserId: '5001',
        ownerName: 'Maya Lin',
        allowedUsers: [{ userId: '6002', name: 'Alex' }],
        clearExistingWebhook: true
      } as never,
      cloudFreeCtx
    )) as { ok: true; value: { status: string; bot?: { botUsername: string } } }
    expect(connected.ok && connected.value.status).toBe('connected')
    expect(bot.telegramBots).toHaveLength(1)
    expect(bot.members.some((m) => m.source === 'telegram' && m.id === '6002')).toBe(true)

    // Owner and allowlisted member succeed; non-allowlisted user is denied fail-closed.
    const sentOwner = await method('bots.telegram.send').handler(
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: RPC params union narrowing in test
      { botId: bot.id, userId: '5001', text: 'Hello owner' } as never,
      cloudFreeCtx
    )
    expect(sentOwner).toMatchObject({ ok: true, value: { chatId: 5001, telegramBotId: '777001' } })

    const sessionId = createOrcaSessionId(() => '45cb03d6-4eef-478f-82c1-5d06d2450568')
    const agentCtx: RpcContext = {
      ...cloudFreeCtx,
      caller: { kind: 'local-cli' },
      orchestrationCaller: {
        address: formatOrcaSessionAddress(sessionId),
        sessionId,
        orcaSessionId: sessionId,
        terminalHandle: null,
        paneKey: null,
        workspaceId: folderWorkspaceKey(bot.folderWorkspaceId)
      }
    }
    const sentMember = await method('bots.telegram.send').handler(
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: RPC params union narrowing in test
      { userId: '6002', text: 'Hello member' } as never,
      agentCtx
    )
    expect(sentMember).toMatchObject({ ok: true, value: { chatId: 6002, telegramBotId: '777001' } })

    await expect(
      method('bots.telegram.send').handler(
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: RPC params union narrowing in test
        { userId: '6002', text: 'No chat' } as never,
        { ...cloudFreeCtx, caller: { kind: 'local-cli' } }
      )
    ).rejects.toThrow("Run this from a bot's chat on its host.")

    const denied = await method('bots.telegram.send').handler(
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: RPC params union narrowing in test
      { botId: bot.id, userId: '9999', text: 'Should not deliver' } as never,
      cloudFreeCtx
    )
    expect(denied).toEqual({ ok: false, error: 'recipient_not_allowed' })

    // Bot-chat shells cannot connect or disconnect Telegram bots; owner shells still can.
    expect(() =>
      method('bots.telegram.connect').handler(
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: RPC params union narrowing in test
        { botId: bot.id, token: TOKEN, ownerUserId: '5001' } as never,
        agentCtx
      )
    ).toThrow(/owner/i)
    expect(() =>
      method('bots.telegram.disconnect').handler(
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: RPC params union narrowing in test
        { botId: bot.id, telegramBotId: '777001' } as never,
        agentCtx
      )
    ).toThrow(/owner/i)

    const ownerCliCtx: RpcContext = { ...cloudFreeCtx, caller: { kind: 'local-cli' } }
    const ownerDisconnected = await method('bots.telegram.disconnect').handler(
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: RPC params union narrowing in test
      { botId: bot.id, telegramBotId: '777001' } as never,
      ownerCliCtx
    )
    expect(ownerDisconnected).toEqual({ ok: true, value: undefined })
  })
})
