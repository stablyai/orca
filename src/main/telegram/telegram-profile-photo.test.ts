import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type * as z from 'zod'
import { BOT_AVATAR_FILE, mascotAvatar, uploadAvatar } from '../../shared/bot-avatar'
import { BotSchema, type Bot } from '../../shared/bot-types'
import { botSlackIconLook } from '../../shared/bots/bot-slack-icon'
import type {
  ConnectorTelegramPairingPollResult,
  ConnectorTelegramPairingStartResult
} from '../../shared/connector-bot-telegram-contract'
import { detectImageFileSignature } from '../../shared/file-content/image-file-signature'
import { readRasterImageDimensions } from '../../shared/file-preview/raster-image-dimensions'
import { localBotHomeFilesystem } from '../bots/bot-home'
import { BotSlackIcons } from '../bots/bot-slack-icon-store'
import { encodePngRgba } from '../browser/cdp/commands/cdp-png-codec'
import type { RpcContext } from '../runtime/rpc/core'
import { BOT_TELEGRAM_METHODS } from '../runtime/rpc/methods/bots-telegram'
import { FakeTelegramServer } from './__tests__/fake-telegram-server'
import { TelegramBotApiClient } from './telegram-bot-api'
import { TelegramCredentialStore } from './telegram-credential-store'
import { TelegramHostService } from './telegram-host-service'
import { convertAvatarToTelegramJpeg } from './telegram-profile-photo-jpeg'
import { clearActiveTelegramPairings } from './telegram-setup-service'
import { TelegramStateStore } from './telegram-state-store'

const TOKEN_A = ['910001', `TEST_ONLY_photo_a_${'a'.repeat(20)}`].join(':')
const TOKEN_B = ['910002', `TEST_ONLY_photo_b_${'b'.repeat(20)}`].join(':')
const TOKEN_C = ['910003', `TEST_ONLY_photo_c_${'c'.repeat(20)}`].join(':')

function patternedSquarePng(size: number, r: number, g: number, b: number, a = 255): Uint8Array {
  const rgba = new Uint8Array(size * size * 4)
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const i = (y * size + x) * 4
      const stripe = ((x >> 4) + (y >> 4)) & 1
      rgba[i] = stripe ? r : Math.min(255, r + 40)
      rgba[i + 1] = stripe ? g : Math.max(0, g - 20)
      rgba[i + 2] = b
      rgba[i + 3] = a
    }
  }
  return encodePngRgba(size, size, rgba)
}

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
        return { ok: false as const, status: res.status, error: `http_${res.status}` }
      }
      const parsed = schema.safeParse(JSON.parse((await res.text()) || 'null'))
      return parsed.success
        ? { ok: true as const, value: parsed.data }
        : { ok: false as const, status: res.status, error: 'invalid_response' }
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
  overrides: Partial<Pick<Bot, 'avatar' | 'avatarColor' | 'avatarOutfit' | 'telegramBots'>> = {}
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
  let slackIcons: BotSlackIcons
  let avatarFiles: Map<string, string>
  let currentAccount: string | null = 'acct-1'

  beforeEach(async () => {
    clearActiveTelegramPairings()
    dir = await mkdtemp(join(tmpdir(), 'orca-tg-photo-'))
    avatarFiles = new Map()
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

    bots = [makeBotRecord('bot-scout', 'Scout', { avatar: uploadAvatar('v1') })]

    slackIcons = new BotSlackIcons({
      filesystem: localBotHomeFilesystem,
      root: () => join(dir, 'slack-icons'),
      bot: (botId) => {
        const found = bots.find((b) => b.id === botId)
        if (!found) {
          throw new Error('bot_not_found')
        }
        return found
      },
      enabled: () => true,
      serialize: (work) => work()
    })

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
    await fake.close()
    delete process.env.ORCA_TELEGRAM_API_BASE_URL
    await rm(dir, { recursive: true, force: true })
    vi.restoreAllMocks()
  })

  function makeCtx(): RpcContext {
    const cloud = makeFakeCloud(fake.baseUrl, () => currentAccount)
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: minimal runtime stub wired to real BotSlackIcons and avatar files
    return {
      runtime: {
        telegramHost: host,
        ensureTelegramHost: async () => host,
        getConnectorCloud: () => cloud,
        bots: {
          list: () => bots,
          update: async (id: string, updater: (saved: Bot) => Partial<Bot>) => {
            bots = bots.map((b) => (b.id === id ? { ...b, ...updater(b) } : b))
            return bots.find((b) => b.id === id)!
          },
          readAvatarImage: async (botId: string) => {
            const path = avatarFiles.get(botId)
            return path ? localBotHomeFilesystem.readBytes(path) : null
          },
          slackIcons
        }
      }
    } as unknown as RpcContext
  }

  async function runOneTapPairing(
    ctx: RpcContext,
    botId: string,
    token: string,
    replaceTelegramBotId?: string
  ): Promise<ConnectorTelegramPairingPollResult> {
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: narrow RPC handler union
    const started = (await rpcMethod('bots.telegram.startPairing').handler(
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: narrow RPC params union
      { botId, ...(replaceTelegramBotId ? { replaceTelegramBotId } : {}) } as never,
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

  it('uploads an uploaded PNG picture once as a valid JPEG during new one-tap creation', async () => {
    const uploadedPng = patternedSquarePng(1024, 32, 128, 224, 200)
    const avatarPath = join(dir, BOT_AVATAR_FILE)
    await writeFile(avatarPath, uploadedPng)
    avatarFiles.set('bot-scout', avatarPath)

    const res = await runOneTapPairing(makeCtx(), 'bot-scout', TOKEN_A)
    expect(res.status).toBe('connected')

    const photoCalls = fake.recordedCalls.filter((c) => c.method === 'setMyProfilePhoto')
    expect(photoCalls).toHaveLength(1)
    expect(photoCalls[0]?.token).toBe(TOKEN_A)

    const storedPhotos = fake.getBotProfilePhotos(TOKEN_A)
    expect(storedPhotos).toHaveLength(1)
    const uploadedJpeg = storedPhotos[0]!
    expect(detectImageFileSignature(uploadedJpeg)?.mimeType).toBe('image/jpeg')
    // Source 1024x1024 is downscaled to Telegram's 640x640 target edge.
    expect(readRasterImageDimensions(uploadedJpeg)).toEqual({ width: 640, height: 640 })

    const api = new TelegramBotApiClient({ token: TOKEN_A, apiBaseUrl: fake.baseUrl })
    const fetched = await api.getUserProfilePhotos({ userId: 910001, limit: 1 })
    expect(fetched.total_count).toBe(1)
    expect(fetched.photos[0]?.[0]).toMatchObject({ width: 640, height: 640 })
  })

  it('uploads a default mascot picture from existing slackIcons storage on new one-tap creation', async () => {
    bots = [
      makeBotRecord('bot-scout', 'Scout', {
        avatar: mascotAvatar('A1'),
        avatarColor: '#1f2126',
        avatarOutfit: null
      })
    ]
    const look = botSlackIconLook(bots[0]!)!
    const mascotPng = patternedSquarePng(512, 240, 140, 60)
    expect(await slackIcons.store('bot-scout', look, mascotPng)).toBe(true)

    const res = await runOneTapPairing(makeCtx(), 'bot-scout', TOKEN_A)
    expect(res.status).toBe('connected')

    expect(fake.recordedCalls.filter((c) => c.method === 'setMyProfilePhoto')).toHaveLength(1)
    const stored = fake.getBotProfilePhotos(TOKEN_A)
    expect(stored).toHaveLength(1)
    expect(detectImageFileSignature(stored[0]!)?.mimeType).toBe('image/jpeg')
    expect(readRasterImageDimensions(stored[0]!)).toEqual({ width: 512, height: 512 })
  })

  it('skips photo upload cleanly when agent has no picture or an emoji avatar', async () => {
    bots = [
      makeBotRecord('bot-scout', 'Scout', { avatar: null }),
      makeBotRecord('bot-pip', 'Pip', { avatar: '🚀' })
    ]
    const ctx = makeCtx()
    expect((await runOneTapPairing(ctx, 'bot-scout', TOKEN_A)).status).toBe('connected')
    expect((await runOneTapPairing(ctx, 'bot-pip', TOKEN_B)).status).toBe('connected')

    expect(fake.recordedCalls.filter((c) => c.method === 'setMyProfilePhoto')).toHaveLength(0)
    expect(fake.recordedCalls.filter((c) => c.method === 'getUserProfilePhotos')).toHaveLength(0)
    expect(fake.getBotProfilePhotos(TOKEN_A)).toHaveLength(0)
    expect(fake.getBotProfilePhotos(TOKEN_B)).toHaveLength(0)
  })

  it('never overwrites an existing Telegram profile photo', async () => {
    const avatarPath = join(dir, BOT_AVATAR_FILE)
    await writeFile(avatarPath, patternedSquarePng(512, 10, 200, 100))
    avatarFiles.set('bot-scout', avatarPath)

    const existingPhoto = (await convertAvatarToTelegramJpeg(patternedSquarePng(512, 220, 40, 40)))!
    fake.setBotProfilePhoto(TOKEN_A, existingPhoto)

    const res = await runOneTapPairing(makeCtx(), 'bot-scout', TOKEN_A)
    expect(res.status).toBe('connected')

    expect(fake.recordedCalls.filter((c) => c.method === 'getUserProfilePhotos')).toHaveLength(1)
    expect(fake.recordedCalls.filter((c) => c.method === 'setMyProfilePhoto')).toHaveLength(0)
    expect(fake.getBotProfilePhotos(TOKEN_A)).toHaveLength(1)
    expect(Buffer.from(fake.getBotProfilePhotos(TOKEN_A)[0]!)).toEqual(Buffer.from(existingPhoto))
  })

  it('does not break pairing when photo upload or profile check fails, and redacts token in warnings', async () => {
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    const avatarPath = join(dir, BOT_AVATAR_FILE)
    await writeFile(avatarPath, patternedSquarePng(512, 80, 90, 200))
    avatarFiles.set('bot-scout', avatarPath)

    fake.injectNextError(TOKEN_A, 'setMyProfilePhoto', {
      status: 500,
      errorCode: 500,
      description: `Internal Error for bot${TOKEN_A}`
    })

    const ctx = makeCtx()
    const res1 = await runOneTapPairing(ctx, 'bot-scout', TOKEN_A)
    expect(res1.status).toBe('connected')
    expect(bots[0]?.telegramBots).toHaveLength(1)
    expect(warnSpy.mock.calls.flat().map(String).join('\n')).not.toContain(TOKEN_A.split(':')[1]!)

    // If getUserProfilePhotos fails, fail safe (never blindly overwrite) and still finish pairing.
    bots.push(makeBotRecord('bot-pip', 'Pip', { avatar: uploadAvatar('v1') }))
    avatarFiles.set('bot-pip', avatarPath)
    fake.injectNextError(TOKEN_B, 'getUserProfilePhotos', {
      status: 502,
      errorCode: 502,
      description: 'Bad Gateway'
    })
    const res2 = await runOneTapPairing(ctx, 'bot-pip', TOKEN_B)
    expect(res2.status).toBe('connected')
    expect(
      fake.recordedCalls.filter((c) => c.token === TOKEN_B && c.method === 'setMyProfilePhoto')
    ).toHaveLength(0)

    // Corrupt avatar PNG on disk does not break pairing.
    const corruptPath = join(dir, 'corrupt.png')
    await writeFile(corruptPath, Buffer.from('not-a-valid-png'))
    bots.push(makeBotRecord('bot-wren', 'Wren', { avatar: uploadAvatar('v1') }))
    avatarFiles.set('bot-wren', corruptPath)
    const res3 = await runOneTapPairing(ctx, 'bot-wren', TOKEN_C)
    expect(res3.status).toBe('connected')
    expect(
      fake.recordedCalls.filter((c) => c.token === TOKEN_C && c.method === 'setMyProfilePhoto')
    ).toHaveLength(0)
  })

  it('never uploads a photo on reconnect, manual token connect, webhook conflict clear, or startup', async () => {
    const avatarPath = join(dir, BOT_AVATAR_FILE)
    await writeFile(avatarPath, patternedSquarePng(512, 40, 160, 240))
    avatarFiles.set('bot-scout', avatarPath)

    // Seed an existing Telegram link for reconnect.
    bots = [
      makeBotRecord('bot-scout', 'Scout', {
        avatar: uploadAvatar('v1'),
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

    // 1. Reconnect (replaceTelegramBotId set) must not upload a photo.
    const reconnected = await runOneTapPairing(ctx, 'bot-scout', TOKEN_B, '910001')
    expect(reconnected.status).toBe('connected')

    // 2. Manual pasted token must not upload a photo.
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: narrow RPC handler union
    const manual = (await rpcMethod('bots.telegram.connectToken').handler(
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: narrow RPC params union
      { botId: 'bot-scout', token: TOKEN_C } as never,
      ctx
    )) as { ok: boolean }
    expect(manual.ok).toBe(true)

    // 3. Startup with existing saved credentials must not backfill photos.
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

    // 4. Webhook conflict clear must not upload a photo.
    bots.push(makeBotRecord('bot-pip', 'Pip', { avatar: uploadAvatar('v1') }))
    avatarFiles.set('bot-pip', avatarPath)
    fake.setWebhookUrl(TOKEN_A, 'https://example.invalid/webhook')
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: narrow RPC handler union
    const started = (await rpcMethod('bots.telegram.startPairing').handler(
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: narrow RPC params union
      { botId: 'bot-pip' } as never,
      ctx
    )) as { ok: true; value: ConnectorTelegramPairingStartResult }
    fake.completePairing(started.value.pairingId, {
      token: TOKEN_A,
      botUsername: started.value.suggestedUsername,
      ownerUserId: '5001'
    })
    const conflict = await rpcMethod('bots.telegram.pollPairing').handler(
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: narrow RPC params union
      { pairingId: started.value.pairingId } as never,
      ctx
    )
    expect(conflict).toMatchObject({ ok: true, value: { status: 'webhook_conflict' } })
    const cleared = await rpcMethod('bots.telegram.clearWebhookAndConnect').handler(
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: narrow RPC params union
      { pairingId: started.value.pairingId } as never,
      ctx
    )
    expect(cleared).toMatchObject({ ok: true, value: { status: 'connected' } })

    expect(fake.recordedCalls.filter((c) => c.method === 'setMyProfilePhoto')).toHaveLength(0)
    expect(fake.recordedCalls.filter((c) => c.method === 'getUserProfilePhotos')).toHaveLength(0)
  })

  it('prevents cross-agent and cross-account photo leaks', async () => {
    const avatarA = join(dir, 'avatar-a.png')
    await writeFile(avatarA, patternedSquarePng(512, 20, 90, 230))
    avatarFiles.set('bot-scout', avatarA)

    bots = [
      makeBotRecord('bot-scout', 'Scout', { avatar: uploadAvatar('v1') }),
      makeBotRecord('bot-pip', 'Pip', { avatar: null }),
      makeBotRecord('bot-wren', 'Wren', { avatar: uploadAvatar('v1') })
    ]
    avatarFiles.set('bot-wren', avatarA)

    const ctx = makeCtx()
    // Concurrent pairing of Scout (has photo) and Pip (no photo): no bleed into Pip.
    const [rScout, rPip] = await Promise.all([
      runOneTapPairing(ctx, 'bot-scout', TOKEN_A),
      runOneTapPairing(ctx, 'bot-pip', TOKEN_B)
    ])
    expect(rScout.status).toBe('connected')
    expect(rPip.status).toBe('connected')
    expect(fake.getBotProfilePhotos(TOKEN_A)).toHaveLength(1)
    expect(fake.getBotProfilePhotos(TOKEN_B)).toHaveLength(0)

    // Account switch between startPairing and cached pollPairing retry: must not upload across accounts.
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: narrow RPC handler union
    const started = (await rpcMethod('bots.telegram.startPairing').handler(
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: narrow RPC params union
      { botId: 'bot-wren' } as never,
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
    const first = await rpcMethod('bots.telegram.pollPairing').handler(
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: narrow RPC params union
      { pairingId: started.value.pairingId } as never,
      ctx
    )
    expect(first).toMatchObject({ ok: true, value: { status: 'error' } })

    currentAccount = 'acct-2'
    const retried = await rpcMethod('bots.telegram.pollPairing').handler(
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: narrow RPC params union
      { pairingId: started.value.pairingId } as never,
      ctx
    )
    expect(retried).toMatchObject({ ok: true, value: { status: 'connected' } })
    expect(fake.getBotProfilePhotos(TOKEN_C)).toHaveLength(0)
  })
})
