import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type * as z from 'zod'
import { BotSchema, type Bot } from '#shared/bot-types'
import type {
  ConnectorTelegramPairingPollResult,
  ConnectorTelegramPairingStartResult
} from '#shared/connector-bot-telegram-contract'
import { FakeTelegramServer } from '../../../../../telegram/__tests__/fake-telegram-server'
import { TelegramCredentialStore } from '../../../../../telegram/telegram-credential-store'
import { TelegramHostService } from '../../../../../telegram/telegram-host-service'
import { TelegramStateStore } from '../../../../../telegram/telegram-state-store'
import { createTelegramPairingClient } from '../../../../../telegram/telegram-pairing-client'
import {
  clearActiveTelegramPairings,
  clearWebhookAndFinishPairing,
  finishTelegramConnect,
  pollTelegramPairing,
  startTelegramPairing
} from '../../../../../telegram/telegram-setup-service'
import { commitTelegramLink } from '../../../../../telegram/telegram-link-record'
import type { RpcContext } from '../../../core'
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

  function makeCtx(activeHost: TelegramHostService | null): RpcContext {
    const cloud = makeFakeCloud(fake.baseUrl)
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: minimal runtime stub for RPC unit tests
    return {
      runtime: {
        parts: {
          bots: {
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
            records: {
              list: () => [bot],
              update: async (_id: string, updater: (saved: Bot) => Partial<Bot>) => {
                bot = { ...bot, ...updater(bot) }
                return bot
              }
            }
          }
        }
      }
    } as unknown as RpcContext
  }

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

  it('removes an old link without stopping the bot where it was set up again', async () => {
    await finishTelegramConnect({
      host,
      updateBot: async () => {},
      input: { botId: 'bot-other', token: TOKEN, botUsername: 'scout_a8f29c10fe_bot' },
      apiBaseUrl: fake.baseUrl
    })
    bot = { ...bot, telegramBots: [{ telegramBotId: '777001', botUsername: 'scout_bot' }] }
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: RPC params union narrowing in test
    const params = { botId: bot.id, telegramBotId: '777001' } as never
    await method('bots.telegram.disconnect').handler(params, makeCtx(host))
    expect(bot.telegramBots).toEqual([])
    expect(host.getCredential('777001')?.botId).toBe('bot-other')
  })

  it('takes the link and its people off when the caller loses access while the login goes', async () => {
    await finishTelegramConnect({
      host,
      updateBot: async () => {},
      input: { botId: bot.id, token: TOKEN, botUsername: 'scout_a8f29c10fe_bot' },
      apiBaseUrl: fake.baseUrl
    })
    const member = { id: '5001', name: 'Maya', source: 'telegram' as const, workspaceId: '777001' }
    const link = { telegramBotId: '777001', botUsername: 'scout_bot' }
    bot = { ...bot, telegramBots: [link], members: [member] }
    let access = 'full'
    const deleteBot = credStore.deleteBot.bind(credStore)
    vi.spyOn(credStore, 'deleteBot').mockImplementation(async (id) => {
      access = 'member'
      return deleteBot(id)
    })
    const ctx = makeCtx(host)
    Reflect.set(ctx, 'callerScope', { kind: 'bot-share', accountId: 'mate', botId: bot.id })
    Reflect.set(ctx.runtime.parts.bots.records, 'shareRoles', { accessOf: () => access })
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: RPC params union narrowing in test
    const params = { botId: bot.id, telegramBotId: '777001' } as never
    expect(await method('bots.telegram.disconnect').handler(params, ctx)).toEqual({ ok: true })
    expect(host.getCredential('777001')).toBeNull()
    expect(bot).toMatchObject({ telegramBots: [], members: [] })

    // Lost before anything was removed, the whole link stays.
    bot = { ...bot, telegramBots: [link], members: [member] }
    expect(await method('bots.telegram.disconnect').handler(params, ctx)).toMatchObject({
      ok: false
    })
    expect(bot).toMatchObject({ telegramBots: [link], members: [member] })
  })

  it.each([false, true])('links a teammate’s bot only while no team has it: %s', async (onTeam) => {
    const ctx = makeCtx(host)
    Reflect.set(ctx, 'callerScope', { kind: 'bot-share', accountId: 'mate', botId: bot.id })
    const shareRoles = { accessOf: () => 'full', onlyOwnerConnects: () => onTeam }
    Reflect.set(ctx.runtime.parts.bots.records, 'shareRoles', shareRoles)
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: RPC params union narrowing in test
    const params = { botId: bot.id, token: TOKEN } as never
    const connected = await method('bots.telegram.connectToken').handler(params, ctx)
    expect(connected).toMatchObject({ ok: !onTeam })
    expect([host.getCredential('777001') !== null, bot.telegramBots?.length ?? 0]).toEqual(
      onTeam ? [false, 0] : [true, 1]
    )
  })

  it('keeps a link made anew while a removal whose caller lost access still clears up', async () => {
    const updateBot = async (_id: string, updater: (saved: Bot) => Partial<Bot>) => {
      bot = { ...bot, ...updater(bot) }
    }
    const input = { botId: bot.id, token: TOKEN, botUsername: 'scout_a8f29c10fe_bot' }
    await finishTelegramConnect({ host, updateBot, input, apiBaseUrl: fake.baseUrl })
    const saved = host.getCredential('777001')!
    const [clearing, cleared] = [Promise.withResolvers<void>(), Promise.withResolvers<void>()]
    const purge = vi.spyOn(TelegramStateStore.prototype, 'purgeBot').mockImplementation(() => {
      clearing.resolve()
      return cleared.promise
    })
    let access = 'full'
    const ctx = makeCtx(host)
    Reflect.set(ctx, 'callerScope', { kind: 'bot-share', accountId: 'mate', botId: bot.id })
    Reflect.set(ctx.runtime.parts.bots.records, 'shareRoles', { accessOf: () => access })
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: RPC params union narrowing in test
    const params = { botId: bot.id, telegramBotId: '777001' } as never
    const removing = method('bots.telegram.disconnect').handler(params, ctx)
    await clearing.promise
    access = 'member'
    const attach = vi.spyOn(host, 'attachBot')
    const again = commitTelegramLink(host, updateBot, saved, undefined)
    await new Promise((settled) => setImmediate(settled))
    expect(attach).not.toHaveBeenCalled()
    cleared.resolve()
    await Promise.all([removing, again])
    purge.mockRestore()
    expect(host.getCredential('777001')?.botId).toBe(bot.id)
    expect(bot.telegramBots).toMatchObject([{ telegramBotId: '777001' }])
  })

  it('puts back the credential there was when a reconnect can’t be saved', async () => {
    const connect = (botId: string, updateBot: () => Promise<void>) =>
      finishTelegramConnect({
        host,
        updateBot,
        input: { botId, token: TOKEN, botUsername: 'scout_a8f29c10fe_bot' },
        apiBaseUrl: fake.baseUrl
      })
    await connect('bot-other', async () => {})
    const before = host.getCredential('777001')
    const refused = connect(bot.id, async () => {
      throw new Error('denied')
    })
    await refused.catch(() => undefined)
    expect(before?.botId).toBe('bot-other')
    expect(host.getCredential('777001')).toMatchObject({ botId: 'bot-other', botToken: TOKEN })
  })

  it('ends on the credential there was when two overlapping reconnects both can’t be saved', async () => {
    const input = { botId: 'bot-other', token: TOKEN, botUsername: 'scout_a8f29c10fe_bot' }
    const updateBot = async () => {}
    await finishTelegramConnect({ host, updateBot, input, apiBaseUrl: fake.baseUrl })
    const original = host.getCredential('777001')!
    const saving = Promise.withResolvers<void>()
    const denied = Promise.withResolvers<never>()
    const reconnect = (botId: string) =>
      commitTelegramLink(
        host,
        () => {
          saving.resolve()
          return denied.promise
        },
        { ...original, botId },
        undefined
      )
    const first = reconnect('bot-first')
    await saving.promise
    const both = Promise.allSettled([first, reconnect('bot-second')])
    denied.reject(new Error('denied'))
    expect((await both).map(({ status }) => status)).toEqual(['rejected', 'rejected'])
    expect(host.getCredential('777001')).toEqual(original)
    expect((await credStore.listBots()).map(({ botId }) => botId)).toEqual(['bot-other'])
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
})
