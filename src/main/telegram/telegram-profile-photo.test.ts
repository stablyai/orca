import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type * as z from 'zod'
import { BotSchema, type Bot } from '../../shared/bot-types'
import type {
  ConnectorTelegramPairingPollResult,
  ConnectorTelegramPairingStartResult
} from '../../shared/connector-bot-telegram-contract'
import {
  LOCAL_CONNECTOR_CREDENTIALS_UNREADABLE,
  LOCAL_CONNECTOR_HOST_START_FAILED
} from '../../shared/connectors/local-connector-host-contract'
import { detectImageFileSignature } from '../../shared/file-content/image-file-signature'
import { readRasterImageDimensions } from '../../shared/file-preview/raster-image-dimensions'
import { PAIRED_REQUEST_PARAMS_MAX_BYTES } from '../../shared/remote-runtime/paired-request-budget'
import {
  BotTelegramStartPairing,
  TELEGRAM_INITIAL_PHOTO_MAX_BASE64_CHARS
} from '../../shared/rpc-contract/bots-connector-setup-params'
import { encodePngRgba } from '../browser/cdp/commands/cdp-png-codec'
import type { RpcContext } from '../runtime/rpc/core'
import { BOT_TELEGRAM_METHODS } from '../runtime/rpc/methods/bots-telegram'
import { FakeTelegramServer } from './__tests__/fake-telegram-server'
import { TelegramBotApiClient } from './telegram-bot-api'
import { TelegramCredentialStore } from './telegram-credential-store'
import { TelegramHostService } from './telegram-host-service'
import { applyInitialTelegramProfilePhoto } from './telegram-initial-photo'
import { createTelegramPairingClient } from './telegram-pairing-client'
import {
  clearActiveTelegramPairings,
  pollTelegramPairing,
  startTelegramPairing
} from './telegram-setup-service'
import { TelegramStateStore } from './telegram-state-store'

const TOKEN_A = ['910001', `TEST_ONLY_photo_a_${'a'.repeat(20)}`].join(':')
const TOKEN_B = ['910002', `TEST_ONLY_photo_b_${'b'.repeat(20)}`].join(':')
const TOKEN_C = ['910003', `TEST_ONLY_photo_c_${'c'.repeat(20)}`].join(':')
const FIXED_NOW_MS = 1_700_000_000_000

// Authentic 16x16 JFIF JPEGs (solid blue and solid red) produced by Apple ImageIO.
const BLUE_JPEG_BASE64 =
  '/9j/4AAQSkZJRgABAQAASABIAAD/4QBMRXhpZgAATU0AKgAAAAgAAYdpAAQAAAABAAAAGgAAAAAAA6ABAAMAAAABAAEAAKACAAQAAAABAAAAEKADAAQAAAABAAAAEAAAAAD/7QA4UGhvdG9zaG9wIDMuMAA4QklNBAQAAAAAAAA4QklNBCUAAAAAABDUHYzZjwCyBOmACZjs+EJ+/8AAEQgAEAAQAwEiAAIRAQMRAf/EAB8AAAEFAQEBAQEBAAAAAAAAAAABAgMEBQYHCAkKC//EALUQAAIBAwMCBAMFBQQEAAABfQECAwAEEQUSITFBBhNRYQcicRQygZGhCCNCscEVUtHwJDNicoIJChYXGBkaJSYnKCkqNDU2Nzg5OkNERUZHSElKU1RVVldYWVpjZGVmZ2hpanN0dXZ3eHl6g4SFhoeIiYqSk5SVlpeYmZqio6Slpqeoqaqys7S1tre4ubrCw8TFxsfIycrS09TV1tfY2drh4uPk5ebn6Onq8fLz9PX29/j5+v/EAB8BAAMBAQEBAQEBAQEAAAAAAAABAgMEBQYHCAkKC//EALURAAIBAgQEAwQHBQQEAAECdwABAgMRBAUhMQYSQVEHYXETIjKBCBRCkaGxwQkjM1LwFWJy0QoWJDThJfEXGBkaJicoKSo1Njc4OTpDREVGR0hJSlNUVVZXWFlaY2RlZmdoaWpzdHV2d3h5eoKDhIWGh4iJipKTlJWWl5iZmqKjpKWmp6ipqrKztLW2t7i5usLDxMXGx8jJytLT1NXW19jZ2uLj5OXm5+jp6vLz9PX29/j5+v/bAEMAAQEBAQEBAgEBAgMCAgIDBAMDAwMEBgQEBAQEBgcGBgYGBgYHBwcHBwcHBwgICAgICAkJCQkJCwsLCwsLCwsLC//bAEMBAgICAwMDBQMDBQsIBggLCwsLCwsLCwsLCwsLCwsLCwsLCwsLCwsLCwsLCwsLCwsLCwsLCwsLCwsLCwsLCwsLC//dAAQAAf/aAAwDAQACEQMRAD8A+b6KKK/0AP4fP//Z'
const RED_JPEG_BASE64 =
  '/9j/4AAQSkZJRgABAQAASABIAAD/4QBMRXhpZgAATU0AKgAAAAgAAYdpAAQAAAABAAAAGgAAAAAAA6ABAAMAAAABAAEAAKACAAQAAAABAAAAEKADAAQAAAABAAAAEAAAAAD/7QA4UGhvdG9zaG9wIDMuMAA4QklNBAQAAAAAAAA4QklNBCUAAAAAABDUHYzZjwCyBOmACZjs+EJ+/8AAEQgAEAAQAwEiAAIRAQMRAf/EAB8AAAEFAQEBAQEBAAAAAAAAAAABAgMEBQYHCAkKC//EALUQAAIBAwMCBAMFBQQEAAABfQECAwAEEQUSITFBBhNRYQcicRQygZGhCCNCscEVUtHwJDNicoIJChYXGBkaJSYnKCkqNDU2Nzg5OkNERUZHSElKU1RVVldYWVpjZGVmZ2hpanN0dXZ3eHl6g4SFhoeIiYqSk5SVlpeYmZqio6Slpqeoqaqys7S1tre4ubrCw8TFxsfIycrS09TV1tfY2drh4uPk5ebn6Onq8fLz9PX29/j5+v/EAB8BAAMBAQEBAQEBAQEAAAAAAAABAgMEBQYHCAkKC//EALURAAIBAgQEAwQHBQQEAAECdwABAgMRBAUhMQYSQVEHYXETIjKBCBRCkaGxwQkjM1LwFWJy0QoWJDThJfEXGBkaJicoKSo1Njc4OTpDREVGR0hJSlNUVVZXWFlaY2RlZmdoaWpzdHV2d3h5eoKDhIWGh4iJipKTlJWWl5iZmqKjpKWmp6ipqrKztLW2t7i5usLDxMXGx8jJytLT1NXW19jZ2uLj5OXm5+jp6vLz9PX29/j5+v/bAEMAAQEBAQEBAgEBAgMCAgIDBAMDAwMEBgQEBAQEBgcGBgYGBgYHBwcHBwcHBwgICAgICAkJCQkJCwsLCwsLCwsLC//bAEMBAgICAwMDBQMDBQsIBggLCwsLCwsLCwsLCwsLCwsLCwsLCwsLCwsLCwsLCwsLCwsLCwsLCwsLCwsLCwsLCwsLC//dAAQAAf/aAAwDAQACEQMRAD8A/O+iiivwc/1oP//Z'

function makeFakeCloud(baseUrl: string, account: () => string | null = () => 'acct-1') {
  return {
    knownAccount: account,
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
        return {
          ok: false as const,
          status: res.status,
          error: `http_${res.status}`,
          retryAfterMs: null
        }
      }
      const parsed = schema.safeParse(JSON.parse((await res.text()) || 'null'))
      return parsed.success
        ? { ok: true as const, value: parsed.data }
        : { ok: false as const, status: res.status, error: 'invalid_response', retryAfterMs: null }
    }
  }
}

const rpcMethod = (name: string) => {
  const found = BOT_TELEGRAM_METHODS.find((m) => m.name === name)
  if (!found) {
    throw new Error(`missing method ${name}`)
  }
  return found
}

function makeBotRecord(
  id: string,
  name: string,
  overrides: Partial<Pick<Bot, 'avatar' | 'telegramBots'>> = {}
): Bot {
  return BotSchema.parse({
    id,
    name,
    hostId: 'local',
    folder: name.toLowerCase(),
    folderWorkspaceId: `ws-${id}`,
    agent: 'claude',
    avatar: null,
    paused: false,
    notifications: { needsPermission: true, taskComplete: true, couldNotFinish: true },
    members: [],
    slack: null,
    linear: null,
    github: null,
    createdAt: 1,
    updatedAt: 1,
    ...overrides
  })
}

describe('Telegram initial profile photo on one-tap creation', () => {
  let dir = ''
  let fake: FakeTelegramServer
  let host: TelegramHostService
  let credStore: TelegramCredentialStore
  let bots: Bot[]
  let currentAccount: string | null = 'acct-1'

  beforeEach(async () => {
    clearActiveTelegramPairings()
    dir = await mkdtemp(join(tmpdir(), 'orca-tg-photo-'))
    currentAccount = 'acct-1'
    fake = new FakeTelegramServer()
    for (const [token, id, firstName, username] of [
      [TOKEN_A, 910001, 'Scout', 'scout_photo_bot'],
      [TOKEN_B, 910002, 'Pip', 'pip_photo_bot'],
      [TOKEN_C, 910003, 'Wren', 'wren_photo_bot']
    ] as const) {
      fake.registerBot(token, {
        id,
        is_bot: true,
        first_name: firstName,
        username,
        can_join_groups: true,
        can_read_all_group_messages: false,
        supports_inline_queries: false
      })
    }
    await fake.start()
    process.env.ORCA_TELEGRAM_API_BASE_URL = fake.baseUrl
    bots = [makeBotRecord('bot-scout', 'Scout')]
    credStore = new TelegramCredentialStore(join(dir, 'bots.enc'))
    host = new TelegramHostService({
      userDataPath: dir,
      getBots: () => bots,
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
    await host.poller.stopAll()
    await host.stateStore.flush().catch(() => undefined)
    await fake.close()
    delete process.env.ORCA_TELEGRAM_API_BASE_URL
    await rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 })
    vi.restoreAllMocks()
  })

  function makeCtx(): RpcContext {
    const cloud = makeFakeCloud(fake.baseUrl, () => currentAccount)
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: minimal runtime stub for real BOT_TELEGRAM_METHODS RPC tests
    return {
      runtime: {
        telegramHost: host,
        getConnectorCloud: () => cloud,
        bots: {
          list: () => bots,
          update: async (id: string, updater: (saved: Bot) => Partial<Bot>) => {
            bots = bots.map((b) => (b.id === id ? { ...b, ...updater(b) } : b))
            return bots.find((b) => b.id === id)!
          }
        }
      }
    } as unknown as RpcContext
  }

  async function runOneTapPairing(
    ctx: RpcContext,
    botId: string,
    token: string,
    opts: { replaceTelegramBotId?: string; profilePhotoJpeg?: string } = {}
  ): Promise<ConnectorTelegramPairingPollResult> {
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: narrow RPC handler union
    const started = (await rpcMethod('bots.telegram.startPairing').handler(
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: narrow RPC params union
      {
        botId,
        ...(opts.replaceTelegramBotId ? { replaceTelegramBotId: opts.replaceTelegramBotId } : {}),
        ...(opts.profilePhotoJpeg ? { profilePhotoJpeg: opts.profilePhotoJpeg } : {})
      } as never,
      ctx
    )) as { ok: true; value: ConnectorTelegramPairingStartResult } | { ok: false; error: string }
    if (!started.ok) {
      throw new Error(`startPairing failed: ${started.error}`)
    }
    fake.completePairing(started.value.pairingId, {
      token,
      botUsername: started.value.suggestedUsername,
      ownerUserId: '5001',
      ownerName: 'Maya Lin',
      ownerUsername: 'mayalin'
    })
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: narrow RPC handler union
    const polled = (await rpcMethod('bots.telegram.pollPairing').handler(
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: narrow RPC params union
      { pairingId: started.value.pairingId } as never,
      ctx
    )) as { ok: true; value: ConnectorTelegramPairingPollResult }
    if (!polled.ok) {
      throw new Error('pollPairing RPC failed')
    }
    return polled.value
  }

  it('returns connected immediately while photo upload is delayed, then finishes upload in background', async () => {
    let releaseUpload!: () => void
    const uploadGate = new Promise<void>((resolve) => {
      releaseUpload = resolve
    })
    let uploadEntered = false
    fake.profilePhotos.setGate(TOKEN_A, 'setMyProfilePhoto', async () => {
      uploadEntered = true
      await uploadGate
    })

    const res = await runOneTapPairing(makeCtx(), 'bot-scout', TOKEN_A, {
      profilePhotoJpeg: BLUE_JPEG_BASE64
    })
    // Setup MUST return connected before the delayed photo request finishes.
    expect(res.status).toBe('connected')
    expect(fake.profilePhotos.list(TOKEN_A)).toHaveLength(0)

    await vi.waitFor(() => expect(uploadEntered).toBe(true), { timeout: 3000 })
    releaseUpload()

    await vi.waitFor(() => expect(fake.profilePhotos.list(TOKEN_A)).toHaveLength(1), {
      timeout: 3000
    })
    const uploaded = fake.profilePhotos.list(TOKEN_A)[0]!
    expect(Buffer.from(uploaded)).toEqual(Buffer.from(BLUE_JPEG_BASE64, 'base64'))
    expect(detectImageFileSignature(uploaded)?.mimeType).toBe('image/jpeg')
    expect(readRasterImageDimensions(uploaded)).toEqual({ width: 16, height: 16 })

    const api = new TelegramBotApiClient({ token: TOKEN_A, apiBaseUrl: fake.baseUrl })
    const fetched = await api.getUserProfilePhotos({ userId: 910001, limit: 1 })
    expect(fetched.total_count).toBe(1)
    expect(fetched.photos[0]?.[0]).toMatchObject({ width: 16, height: 16 })
  })

  it('keeps initial photo budget inside paired RPC frame limits and rejects non-JPG payloads safely', async () => {
    expect(TELEGRAM_INITIAL_PHOTO_MAX_BASE64_CHARS).toBeLessThan(PAIRED_REQUEST_PARAMS_MAX_BYTES)
    expect(
      BotTelegramStartPairing.safeParse({
        botId: 'bot-scout',
        profilePhotoJpeg: 'A'.repeat(TELEGRAM_INITIAL_PHOTO_MAX_BASE64_CHARS + 4)
      }).success
    ).toBe(false)

    // Non-JPG (PNG) payload and headless (omitted photo) both connect cleanly without calling setMyProfilePhoto.
    const pngBase64 = Buffer.from(encodePngRgba(16, 16, new Uint8Array(16 * 16 * 4))).toString(
      'base64'
    )
    bots.push(makeBotRecord('bot-pip', 'Pip'))
    const ctx = makeCtx()
    expect(
      (await runOneTapPairing(ctx, 'bot-scout', TOKEN_A, { profilePhotoJpeg: pngBase64 })).status
    ).toBe('connected')
    expect((await runOneTapPairing(ctx, 'bot-pip', TOKEN_B)).status).toBe('connected')

    await new TelegramBotApiClient({ token: TOKEN_A, apiBaseUrl: fake.baseUrl }).getMe()
    expect(fake.recordedCalls.filter((c) => c.method === 'setMyProfilePhoto')).toHaveLength(0)
    expect(fake.recordedCalls.filter((c) => c.method === 'getUserProfilePhotos')).toHaveLength(0)
  })

  it('never overwrites an existing Telegram profile photo', async () => {
    const existing = Buffer.from(RED_JPEG_BASE64, 'base64')
    fake.profilePhotos.set(TOKEN_A, existing)

    const res = await runOneTapPairing(makeCtx(), 'bot-scout', TOKEN_A, {
      profilePhotoJpeg: BLUE_JPEG_BASE64
    })
    expect(res.status).toBe('connected')

    await vi.waitFor(
      () =>
        expect(fake.recordedCalls.filter((c) => c.method === 'getUserProfilePhotos')).toHaveLength(
          1
        ),
      { timeout: 3000 }
    )
    await new TelegramBotApiClient({ token: TOKEN_A, apiBaseUrl: fake.baseUrl }).getMe()
    expect(fake.recordedCalls.filter((c) => c.method === 'setMyProfilePhoto')).toHaveLength(0)
    expect(Buffer.from(fake.profilePhotos.list(TOKEN_A)[0]!)).toEqual(existing)
  })

  it('never blocks or breaks pairing on upload failure, profile check error, or timeout, and redacts tokens', async () => {
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    fake.injectNextError(TOKEN_A, 'setMyProfilePhoto', {
      status: 500,
      errorCode: 500,
      description: `Internal Error for bot${TOKEN_A}`
    })

    const ctx = makeCtx()
    expect(
      (await runOneTapPairing(ctx, 'bot-scout', TOKEN_A, { profilePhotoJpeg: BLUE_JPEG_BASE64 }))
        .status
    ).toBe('connected')
    await vi.waitFor(() => expect(warnSpy).toHaveBeenCalledTimes(1), { timeout: 3000 })
    expect(warnSpy.mock.calls.flat().map(String).join('\n')).not.toContain(TOKEN_A.split(':')[1]!)

    // getUserProfilePhotos failure fails safe (no overwrite) and leaves pairing connected.
    bots.push(makeBotRecord('bot-pip', 'Pip'))
    fake.injectNextError(TOKEN_B, 'getUserProfilePhotos', {
      status: 502,
      errorCode: 502,
      description: 'Bad Gateway'
    })
    expect(
      (await runOneTapPairing(ctx, 'bot-pip', TOKEN_B, { profilePhotoJpeg: BLUE_JPEG_BASE64 }))
        .status
    ).toBe('connected')
    await vi.waitFor(() => expect(warnSpy).toHaveBeenCalledTimes(2), { timeout: 3000 })
    expect(
      fake.recordedCalls.filter((c) => c.token === TOKEN_B && c.method === 'setMyProfilePhoto')
    ).toHaveLength(0)

    // Hung photo request times out cleanly in background without blocking pollTelegramPairing.
    bots.push(makeBotRecord('bot-wren', 'Wren'))
    let releaseHang!: () => void
    const hang = new Promise<void>((resolve) => {
      releaseHang = resolve
    })
    fake.profilePhotos.setGate(TOKEN_C, 'setMyProfilePhoto', () => hang)
    const pairingClient = createTelegramPairingClient({
      cloud: () => makeFakeCloud(fake.baseUrl)
    })
    const started = await startTelegramPairing(pairingClient, bots[2]!, undefined, FIXED_NOW_MS, {
      account: 'acct-1',
      profilePhotoJpeg: BLUE_JPEG_BASE64
    })
    expect(started.ok).toBe(true)
    if (started.ok) {
      fake.completePairing(started.value.pairingId, {
        token: TOKEN_C,
        botUsername: started.value.suggestedUsername,
        ownerUserId: '5001'
      })
      const polled = await pollTelegramPairing({
        pairingClient,
        host,
        updateBot: async (id, u) => {
          bots = bots.map((b) => (b.id === id ? { ...b, ...u(b) } : b))
        },
        pairingId: started.value.pairingId,
        apiBaseUrl: fake.baseUrl,
        now: FIXED_NOW_MS,
        getCurrentAccount: () => 'acct-1',
        initialPhotoTimeoutMs: 60
      })
      expect(polled.status).toBe('connected')
      await vi.waitFor(() => expect(warnSpy).toHaveBeenCalledTimes(3), { timeout: 3000 })
    }
    releaseHang()
  })

  it('excludes reconnect, manual token, webhook conflict clear, startup, and already-stored credentials', async () => {
    bots = [
      makeBotRecord('bot-scout', 'Scout', {
        telegramBots: [
          {
            telegramBotId: '910001',
            botUsername: 'scout_photo_bot',
            ownerTelegramUserId: '5001'
          }
        ]
      })
    ]
    const ctx = makeCtx()

    // 1. Reconnect (replaceTelegramBotId set) ignores photo even if passed.
    expect(
      (
        await runOneTapPairing(ctx, 'bot-scout', TOKEN_B, {
          replaceTelegramBotId: '910001',
          profilePhotoJpeg: BLUE_JPEG_BASE64
        })
      ).status
    ).toBe('connected')

    // 2. Manual token connect never uploads a photo.
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: narrow RPC handler union
    const manual = (await rpcMethod('bots.telegram.connectToken').handler(
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: narrow RPC params union
      { botId: 'bot-scout', token: TOKEN_C } as never,
      ctx
    )) as { ok: boolean }
    expect(manual.ok).toBe(true)

    // 3. Startup/restart with saved credentials never backfills photos.
    host.stop()
    await host.poller.stopAll()
    const restarted = new TelegramHostService({
      userDataPath: dir,
      getBots: () => bots,
      seam: () => null,
      host: () => ({}),
      credentialStore: credStore,
      stateStore: new TelegramStateStore(join(dir, 'state.json')),
      isEnabled: () => true,
      apiBaseUrl: fake.baseUrl
    })
    await restarted.start()
    restarted.stop()
    await restarted.poller.stopAll()
    await host.start()

    // 4. Existing credential in machine-wide bots.enc skips initial photo upload.
    await credStore.saveBot({
      telegramBotId: '910001',
      botToken: TOKEN_A,
      botUsername: 'scout_photo_bot',
      botId: 'other-profile-agent'
    })
    bots.push(makeBotRecord('bot-pip', 'Pip'))
    expect(
      (await runOneTapPairing(ctx, 'bot-pip', TOKEN_A, { profilePhotoJpeg: BLUE_JPEG_BASE64 }))
        .status
    ).toBe('connected')

    // 5. Webhook conflict clear skips initial photo upload.
    fake.setWebhookUrl(TOKEN_C, 'https://example.invalid/webhook')
    await host.detachBot('910003')
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: narrow RPC handler union
    const started = (await rpcMethod('bots.telegram.startPairing').handler(
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: narrow RPC params union
      { botId: 'bot-pip', profilePhotoJpeg: BLUE_JPEG_BASE64 } as never,
      ctx
    )) as { ok: true; value: ConnectorTelegramPairingStartResult }
    fake.completePairing(started.value.pairingId, {
      token: TOKEN_C,
      botUsername: started.value.suggestedUsername,
      ownerUserId: '5001'
    })
    expect(
      await rpcMethod('bots.telegram.pollPairing').handler(
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: narrow RPC params union
        { pairingId: started.value.pairingId } as never,
        ctx
      )
    ).toMatchObject({ ok: true, value: { status: 'webhook_conflict' } })
    expect(
      await rpcMethod('bots.telegram.clearWebhookAndConnect').handler(
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: narrow RPC params union
        { pairingId: started.value.pairingId } as never,
        ctx
      )
    ).toMatchObject({ ok: true, value: { status: 'connected' } })

    await new TelegramBotApiClient({ token: TOKEN_C, apiBaseUrl: fake.baseUrl }).getMe()
    expect(fake.recordedCalls.filter((c) => c.method === 'setMyProfilePhoto')).toHaveLength(0)
    expect(fake.recordedCalls.filter((c) => c.method === 'getUserProfilePhotos')).toHaveLength(0)
  })

  it('prevents cross-agent and cross-account photo leaks', async () => {
    bots = [
      makeBotRecord('bot-scout', 'Scout'),
      makeBotRecord('bot-pip', 'Pip'),
      makeBotRecord('bot-wren', 'Wren')
    ]
    const ctx = makeCtx()
    const [rScout, rPip] = await Promise.all([
      runOneTapPairing(ctx, 'bot-scout', TOKEN_A, { profilePhotoJpeg: BLUE_JPEG_BASE64 }),
      runOneTapPairing(ctx, 'bot-pip', TOKEN_B)
    ])
    expect(rScout.status).toBe('connected')
    expect(rPip.status).toBe('connected')
    await vi.waitFor(() => expect(fake.profilePhotos.list(TOKEN_A)).toHaveLength(1), {
      timeout: 3000
    })
    expect(fake.profilePhotos.list(TOKEN_B)).toHaveLength(0)

    // Account switch between startPairing and cached pollPairing retry must not upload across accounts.
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: narrow RPC handler union
    const started = (await rpcMethod('bots.telegram.startPairing').handler(
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: narrow RPC params union
      { botId: 'bot-wren', profilePhotoJpeg: BLUE_JPEG_BASE64 } as never,
      ctx
    )) as { ok: true; value: ConnectorTelegramPairingStartResult }
    fake.completePairing(started.value.pairingId, {
      token: TOKEN_C,
      botUsername: started.value.suggestedUsername,
      ownerUserId: '5001'
    })
    fake.injectNextError(TOKEN_C, 'getMe', {
      status: 502,
      errorCode: 502,
      description: 'Bad Gateway'
    })
    expect(
      await rpcMethod('bots.telegram.pollPairing').handler(
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: narrow RPC params union
        { pairingId: started.value.pairingId } as never,
        ctx
      )
    ).toMatchObject({ ok: true, value: { status: 'error' } })

    currentAccount = 'acct-2'
    expect(
      await rpcMethod('bots.telegram.pollPairing').handler(
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: narrow RPC params union
        { pairingId: started.value.pairingId } as never,
        ctx
      )
    ).toMatchObject({ ok: true, value: { status: 'connected' } })
    await new TelegramBotApiClient({ token: TOKEN_C, apiBaseUrl: fake.baseUrl }).getMe()
    expect(fake.profilePhotos.list(TOKEN_C)).toHaveLength(0)

    // Account switch mid-flight while getUserProfilePhotos is pending must abort before setMyProfilePhoto.
    currentAccount = 'acct-1'
    let releaseCheck!: () => void
    const checkGate = new Promise<void>((resolve) => {
      releaseCheck = resolve
    })
    let checkEntered = false
    fake.profilePhotos.setGate(TOKEN_B, 'getUserProfilePhotos', async () => {
      checkEntered = true
      await checkGate
    })
    const photoTask = applyInitialTelegramProfilePhoto({
      api: new TelegramBotApiClient({ token: TOKEN_B, apiBaseUrl: fake.baseUrl }),
      telegramUserId: 910002,
      photoJpeg: Buffer.from(BLUE_JPEG_BASE64, 'base64'),
      isStillEligible: () => currentAccount === 'acct-1'
    })
    await vi.waitFor(() => expect(checkEntered).toBe(true), { timeout: 3000 })
    currentAccount = 'acct-2'
    releaseCheck()
    expect(await photoTask).toBe(false)
    expect(
      fake.recordedCalls.filter((c) => c.token === TOKEN_B && c.method === 'setMyProfilePhoto')
    ).toHaveLength(0)
    expect(fake.profilePhotos.list(TOKEN_B)).toHaveLength(0)
  })

  it('uploads the initial photo once when recovery overwrite succeeds but host start fails on the first poll', async () => {
    const pairingClient = createTelegramPairingClient({
      cloud: () => makeFakeCloud(fake.baseUrl, () => 'acct-1')
    })
    const started = await startTelegramPairing(pairingClient, bots[0]!, undefined, FIXED_NOW_MS, {
      account: 'acct-1',
      profilePhotoJpeg: BLUE_JPEG_BASE64
    })
    expect(started.ok).toBe(true)
    if (!started.ok) {
      return
    }
    fake.completePairing(started.value.pairingId, {
      token: TOKEN_A,
      botUsername: started.value.suggestedUsername,
      ownerUserId: '5001',
      ownerName: 'Maya Lin',
      ownerUsername: 'mayalin'
    })
    const updateBot = async (id: string, updater: (saved: Bot) => Partial<Bot>) => {
      bots = bots.map((b) => (b.id === id ? { ...b, ...updater(b) } : b))
    }

    // Poll 1: recovery callback writes the credential store, then host startup fails once.
    let recovered = false
    const recoveryLifecycle = {
      ensureStarted: async () =>
        recovered
          ? ({ status: 'ready', host } as const)
          : ({ status: 'failed', reason: LOCAL_CONNECTOR_CREDENTIALS_UNREADABLE } as const),
      startIfConfigured: async () => (recovered ? host : null),
      recoverWith: async (overwrite: () => Promise<unknown>) => {
        // Persist the credential into the store as overwriteAndStart does, then fail startup once.
        await overwrite().catch(async () => {
          await credStore.saveBot({
            telegramBotId: '910001',
            botToken: TOKEN_A,
            botUsername: started.value.suggestedUsername,
            botId: 'bot-scout',
            ownerUserId: '5001',
            updatedAt: new Date(FIXED_NOW_MS).toISOString()
          })
        })
        host.stop()
        await host.start()
        recovered = true
        return { status: 'failed', reason: LOCAL_CONNECTOR_HOST_START_FAILED } as const
      },
      credentialFilePath: () => credStore.path,
      endpointOverride: fake.baseUrl
    }
    const cloud = makeFakeCloud(fake.baseUrl, () => 'acct-1')
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: minimal runtime stub for recovery retry RPC test
    const recoveryCtx = {
      runtime: {
        get telegramHost() {
          return recovered ? host : null
        },
        telegramHostLifecycle: recoveryLifecycle,
        getConnectorCloud: () => cloud,
        bots: {
          list: () => bots,
          update: async (id: string, updater: (saved: Bot) => Partial<Bot>) => {
            await updateBot(id, updater)
            return bots.find((b) => b.id === id)!
          }
        }
      }
    } as unknown as RpcContext

    const firstPoll = await rpcMethod('bots.telegram.pollPairing').handler(
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: narrow RPC params union
      { pairingId: started.value.pairingId } as never,
      recoveryCtx
    )
    expect(firstPoll).toEqual({ ok: false, error: LOCAL_CONNECTOR_HOST_START_FAILED })
    expect(host.getCredential('910001')).not.toBeNull()

    // Poll 2: host is now ready with the saved credential; the brand-new bot must still get its photo once.
    const secondPoll = await rpcMethod('bots.telegram.pollPairing').handler(
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: narrow RPC params union
      { pairingId: started.value.pairingId } as never,
      recoveryCtx
    )
    expect(secondPoll).toMatchObject({ ok: true, value: { status: 'connected' } })
    await vi.waitFor(() => expect(fake.profilePhotos.list(TOKEN_A)).toHaveLength(1), {
      timeout: 3000
    })
    expect(
      fake.recordedCalls.filter((c) => c.token === TOKEN_A && c.method === 'setMyProfilePhoto')
    ).toHaveLength(1)
  })
})
