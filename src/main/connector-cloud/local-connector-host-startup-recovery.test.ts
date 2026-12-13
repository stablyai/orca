import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type * as z from 'zod'
import { BotSchema, type Bot, type BotLarkApp, type BotTelegramLink } from '../../shared/bot-types'
import {
  LOCAL_CONNECTOR_CREDENTIALS_UNREADABLE,
  LOCAL_CONNECTOR_HOST_START_FAILED
} from '../../shared/connectors/local-connector-host-contract'
import { setSecretStore } from '../../shared/secure-storage/secret-store'
import { FakeLarkServer } from '../lark/__tests__/fake-lark-server'
import { defaultLarkCredentialStorePath, LarkCredentialStore } from '../lark/lark-credential-store'
import { installLarkHost, type LarkHostService } from '../lark/lark-host-install'
import { FakeTelegramServer } from '../telegram/__tests__/fake-telegram-server'
import {
  defaultTelegramCredentialStorePath,
  TelegramCredentialStore
} from '../telegram/telegram-credential-store'
import { installTelegramHost, type TelegramHostService } from '../telegram/telegram-host-install'
import { clearActiveTelegramPairings } from '../telegram/telegram-setup-service'
import type { RpcContext } from '../runtime/rpc/core'
import { BOT_LARK_METHODS } from '../runtime/rpc/methods/bots-lark'
import { BOT_TELEGRAM_METHODS } from '../runtime/rpc/methods/bots-telegram'

const SECRET_STORE_SLOT = Symbol.for('orca.host.secretStore')
const LARK_APP_ID = 'cli_a1b2c3d4e5f60001'
const LARK_APP_SECRET = 'sec_valid_lark_secret_99'
const TELEGRAM_BOT_ID = '777001'
const TELEGRAM_TOKEN = [`${TELEGRAM_BOT_ID}`, `TEST_ONLY_maya_${'a'.repeat(20)}`].join(':')
const TELEGRAM_BAD_TOKEN = [`${TELEGRAM_BOT_ID}`, `TEST_ONLY_wrong_${'b'.repeat(20)}`].join(':')

function xorBuffer(data: Buffer): Buffer {
  const out = Buffer.alloc(data.length)
  for (let i = 0; i < data.length; i += 1) {
    out[i] = data[i]! ^ 0x5a
  }
  return out
}

function makeBot(patch: Partial<Bot> = {}): Bot {
  return BotSchema.parse({
    id: 'bot-maya',
    name: "Maya's agent",
    hostId: 'local',
    folder: 'maya',
    folderWorkspaceId: 'ws-maya',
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
    ...patch
  })
}

async function callRpc<T>(
  methods: readonly { name: string; handler: (...args: never[]) => Promise<unknown> }[],
  name: string,
  params: unknown,
  ctx: RpcContext
): Promise<T> {
  const method = methods.find((entry) => entry.name === name)
  if (!method) {
    throw new Error(`Missing RPC method ${name}`)
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: dynamic RPC dispatch by name in integration test
  return (method.handler as (p: unknown, c: RpcContext) => Promise<T>)(params, ctx)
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

describe('local connector host startup failure & recovery (Lark + Telegram real wiring)', () => {
  const dirs: string[] = []
  let previousSecretStore: PropertyDescriptor | undefined
  let encryptionAvailable = true

  beforeEach(() => {
    clearActiveTelegramPairings()
    encryptionAvailable = true
    previousSecretStore = Object.getOwnPropertyDescriptor(globalThis, SECRET_STORE_SLOT)
    setSecretStore({
      isEncryptionAvailable: () => encryptionAvailable,
      describeProtectionGap: () => null,
      encryptString: (plaintext) =>
        Buffer.concat([Buffer.from('ENC:'), xorBuffer(Buffer.from(plaintext, 'utf-8'))]),
      decryptString: (ciphertext) => {
        if (!ciphertext.subarray(0, 4).equals(Buffer.from('ENC:'))) {
          throw new Error('bad ciphertext')
        }
        return xorBuffer(ciphertext.subarray(4)).toString('utf-8')
      }
    })
  })

  afterEach(() => {
    if (previousSecretStore) {
      Object.defineProperty(globalThis, SECRET_STORE_SLOT, previousSecretStore)
    } else {
      Reflect.deleteProperty(globalThis, SECRET_STORE_SLOT)
    }
    delete process.env.ORCA_TELEGRAM_API_BASE_URL
    vi.restoreAllMocks()
    for (const dir of dirs.splice(0)) {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  function makeTempDir(prefix: string): string {
    const dir = mkdtempSync(join(tmpdir(), prefix))
    dirs.push(dir)
    return dir
  }

  it('stays idle with zero module loads and zero files created when nothing is configured for Lark or Telegram', async () => {
    const dir = makeTempDir('local-connectors-idle-')
    const bot = makeBot()
    const loadLark = vi.fn(async () => import('../lark/lark-host-service'))
    const loadTelegram = vi.fn(async () => import('../telegram/telegram-host-service'))

    const larkInstalled = installLarkHost({
      deps: { userDataPath: dir, getBots: () => [bot], seam: () => null, host: () => ({}) },
      onInstance: () => undefined,
      isEnabled: () => true,
      loadService: loadLark
    })
    const telegramInstalled = installTelegramHost({
      deps: { userDataPath: dir, getBots: () => [bot], seam: () => null, host: () => ({}) },
      onInstance: () => undefined,
      isEnabled: () => true,
      loadService: loadTelegram
    })

    try {
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: minimal RpcContext for idle state check
      const ctx = {
        runtime: {
          bots: { list: () => [bot] },
          larkHost: null,
          larkHostLifecycle: larkInstalled,
          telegramHost: null,
          telegramHostLifecycle: telegramInstalled
        }
      } as unknown as RpcContext

      expect(await larkInstalled.ensureStarted({ ifConfigured: true })).toEqual({ status: 'idle' })
      expect(await telegramInstalled.ensureStarted({ ifConfigured: true })).toEqual({
        status: 'idle'
      })
      expect(await callRpc(BOT_LARK_METHODS, 'bots.lark.state', null, ctx)).toEqual({
        ok: true,
        value: { apps: [] }
      })
      expect(await callRpc(BOT_TELEGRAM_METHODS, 'bots.telegram.state', null, ctx)).toEqual({
        ok: true,
        value: { bots: [] }
      })

      expect(loadLark).not.toHaveBeenCalled()
      expect(loadTelegram).not.toHaveBeenCalled()
      expect(existsSync(defaultLarkCredentialStorePath(dir))).toBe(false)
      expect(existsSync(join(dir, 'lark-state.json'))).toBe(false)
      expect(existsSync(defaultTelegramCredentialStorePath(dir))).toBe(false)
      expect(existsSync(join(dir, 'telegram', 'state.json'))).toBe(false)
    } finally {
      larkInstalled.stop()
      telegramInstalled.stop()
    }
  })

  it('surfaces Lark decrypt failure through bots.lark.state, then recovers on re-save without restart', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    const dir = makeTempDir('lark-decrypt-recovery-')
    const credPath = defaultLarkCredentialStorePath(dir)
    mkdirSync(dirname(credPath), { recursive: true })
    // Undecryptable ciphertext bytes (missing ENC: header and non-UTF-8 control bytes).
    const corruptBytes = Buffer.from([0x00, 0x01, 0x02, 0xff, 0xfe])
    writeFileSync(credPath, corruptBytes)

    const server = new FakeLarkServer()
    server.registerApp({
      appId: LARK_APP_ID,
      appSecret: LARK_APP_SECRET,
      botOpenId: 'ou_bot_maya',
      botName: "Maya's agent",
      activateStatus: 2,
      groupMsgMissing: false
    })
    await server.start()

    const appRecord: BotLarkApp = {
      appId: LARK_APP_ID,
      region: 'feishu',
      botName: "Maya's agent",
      tenantName: 'Northstar Labs',
      ownerOpenId: 'ou_owner_maya',
      ownerName: 'Maya Lin'
    }
    let bots: Bot[] = [makeBot({ larkApps: [appRecord] })]
    let activeHost: LarkHostService | null = null
    const stateChanges = vi.fn()

    const installed = installLarkHost({
      deps: {
        userDataPath: dir,
        credentialStore: new LarkCredentialStore(credPath),
        domainOverride: server.baseUrl,
        getBots: () => bots,
        seam: () => null,
        host: () => ({}),
        onStateChanged: stateChanges,
        connectRetryBaseMs: 25
      },
      onInstance: (service) => {
        activeHost = service
      },
      isEnabled: () => true
    })

    try {
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: real RpcContext wiring for Lark recovery
      const ctx = {
        runtime: {
          get larkHost() {
            return activeHost
          },
          larkHostLifecycle: installed,
          bots: {
            list: () => bots,
            update: async (id: string, updater: (saved: Bot) => Partial<Bot>) => {
              bots = bots.map((entry) =>
                entry.id === id ? { ...entry, ...updater(entry) } : entry
              )
              return bots.find((entry) => entry.id === id)
            }
          }
        }
      } as unknown as RpcContext

      // 1. State RPC must report credentials_unreadable, never ok-empty or lark_off.
      const failedState = await callRpc<
        { ok: true; value: { apps: unknown[] } } | { ok: false; error: string }
      >(BOT_LARK_METHODS, 'bots.lark.state', null, ctx)
      expect(failedState).toEqual({ ok: false, error: LOCAL_CONNECTOR_CREDENTIALS_UNREADABLE })
      expect(activeHost).toBeNull()

      // 2. A rejected re-save must leave the unreadable file byte-for-byte untouched.
      const badSave = await callRpc(
        BOT_LARK_METHODS,
        'bots.lark.connectManual',
        {
          botId: 'bot-maya',
          region: 'feishu',
          appId: LARK_APP_ID,
          appSecret: 'sec_wrong_secret',
          replaceAppId: LARK_APP_ID
        },
        ctx
      )
      expect(badSave).toEqual({
        ok: true,
        value: { status: 'auth_error', error: 'invalid_credentials' }
      })
      expect(readFileSync(credPath).equals(corruptBytes)).toBe(true)
      expect(await callRpc(BOT_LARK_METHODS, 'bots.lark.state', null, ctx)).toEqual({
        ok: false,
        error: LOCAL_CONNECTOR_CREDENTIALS_UNREADABLE
      })

      // 3. A failed re-save when the secret store cannot seal must also leave the old file untouched.
      encryptionAvailable = false
      const unsealableSave = await callRpc(
        BOT_LARK_METHODS,
        'bots.lark.connectManual',
        {
          botId: 'bot-maya',
          region: 'feishu',
          appId: LARK_APP_ID,
          appSecret: LARK_APP_SECRET,
          replaceAppId: LARK_APP_ID
        },
        ctx
      )
      expect(unsealableSave).toEqual({
        ok: false,
        error: LOCAL_CONNECTOR_CREDENTIALS_UNREADABLE
      })
      expect(readFileSync(credPath).equals(corruptBytes)).toBe(true)
      expect(activeHost).toBeNull()
      encryptionAvailable = true

      // 4. Valid re-save atomically replaces unreadable apps.enc, starts the host, connects WS, and clears failure.
      const recovered = await callRpc<{
        ok: boolean
        value?: {
          status: string
          app: { appId: string; ownerOpenId?: string; tenantName?: string }
        }
      }>(
        BOT_LARK_METHODS,
        'bots.lark.connectManual',
        {
          botId: 'bot-maya',
          region: 'feishu',
          appId: LARK_APP_ID,
          appSecret: LARK_APP_SECRET,
          replaceAppId: LARK_APP_ID
        },
        ctx
      )
      expect(recovered).toMatchObject({
        ok: true,
        value: {
          status: 'connected',
          app: {
            appId: LARK_APP_ID,
            ownerOpenId: 'ou_owner_maya',
            tenantName: 'Northstar Labs'
          }
        }
      })
      expect(activeHost).not.toBeNull()
      await server.waitForClient(LARK_APP_ID)

      await vi.waitFor(async () => {
        const healthyState = await callRpc<
          | { ok: true; value: { apps: { appId: string; wsState: string }[] } }
          | { ok: false; error: string }
        >(BOT_LARK_METHODS, 'bots.lark.state', null, ctx)
        expect(healthyState).toMatchObject({
          ok: true,
          value: { apps: [expect.objectContaining({ appId: LARK_APP_ID, wsState: 'connected' })] }
        })
      })
    } finally {
      installed.stop()
      await server.close()
    }
  })

  it('surfaces Telegram decrypt failure both with and without bot records, then recovers on re-save without restart', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    const dir = makeTempDir('telegram-decrypt-recovery-')
    const credPath = defaultTelegramCredentialStorePath(dir)
    mkdirSync(dirname(credPath), { recursive: true })
    const corruptBytes = Buffer.from([0x00, 0x01, 0x02, 0xff, 0xfe])
    writeFileSync(credPath, corruptBytes)

    const fake = new FakeTelegramServer()
    fake.registerBot(TELEGRAM_TOKEN, {
      id: Number(TELEGRAM_BOT_ID),
      is_bot: true,
      first_name: "Maya's agent",
      username: 'maya_agent_bot',
      can_join_groups: true,
      can_read_all_group_messages: true,
      supports_inline_queries: false
    })
    await fake.start()
    process.env.ORCA_TELEGRAM_API_BASE_URL = fake.baseUrl

    // Case A: corrupt bots.enc with ZERO bot.telegramBots records must report credentials_unreadable, not ok-empty.
    const emptyBot = makeBot()
    let orphanHost: TelegramHostService | null = null
    const orphanInstalled = installTelegramHost({
      deps: {
        userDataPath: dir,
        credentialStore: new TelegramCredentialStore(credPath),
        apiBaseUrl: fake.baseUrl,
        getBots: () => [emptyBot],
        seam: () => null,
        host: () => ({})
      },
      onInstance: (service) => {
        orphanHost = service
      },
      isEnabled: () => true
    })
    try {
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: minimal RpcContext for orphan corrupt bots.enc check
      const orphanCtx = {
        runtime: {
          get telegramHost() {
            return orphanHost
          },
          telegramHostLifecycle: orphanInstalled,
          bots: { list: () => [emptyBot] }
        }
      } as unknown as RpcContext

      expect(await callRpc(BOT_TELEGRAM_METHODS, 'bots.telegram.state', null, orphanCtx)).toEqual({
        ok: false,
        error: LOCAL_CONNECTOR_CREDENTIALS_UNREADABLE
      })
    } finally {
      orphanInstalled.stop()
    }

    // Case B: configured Telegram bot + corrupt bots.enc -> credentials_unreadable -> card face -> re-save recovers.
    const linkRecord: BotTelegramLink = {
      telegramBotId: TELEGRAM_BOT_ID,
      botUsername: 'maya_agent_bot',
      botName: "Maya's agent",
      ownerTelegramUserId: '5001',
      ownerName: 'Maya Lin',
      ownerUsername: 'mayalin'
    }
    let bots: Bot[] = [makeBot({ telegramBots: [linkRecord] })]
    let activeHost: TelegramHostService | null = null
    const cloud = makeFakeCloud(fake.baseUrl)

    const installed = installTelegramHost({
      deps: {
        userDataPath: dir,
        credentialStore: new TelegramCredentialStore(credPath),
        apiBaseUrl: fake.baseUrl,
        getBots: () => bots,
        seam: () => null,
        host: () => ({}),
        updateBot: async (id, updater) => {
          bots = bots.map((entry) => (entry.id === id ? { ...entry, ...updater(entry) } : entry))
        }
      },
      onInstance: (service) => {
        activeHost = service
      },
      isEnabled: () => true
    })

    try {
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: real RpcContext wiring for Telegram recovery
      const ctx = {
        runtime: {
          get telegramHost() {
            return activeHost
          },
          telegramHostLifecycle: installed,
          getConnectorCloud: () => cloud,
          bots: {
            list: () => bots,
            update: async (id: string, updater: (saved: Bot) => Partial<Bot>) => {
              bots = bots.map((entry) =>
                entry.id === id ? { ...entry, ...updater(entry) } : entry
              )
              return bots.find((entry) => entry.id === id)
            }
          }
        }
      } as unknown as RpcContext

      // 1. State RPC returns credentials_unreadable (never telegram_off or ok-empty).
      const failedState = await callRpc<
        { ok: true; value: { bots: unknown[] } } | { ok: false; error: string }
      >(BOT_TELEGRAM_METHODS, 'bots.telegram.state', null, ctx)
      expect(failedState).toEqual({ ok: false, error: LOCAL_CONNECTOR_CREDENTIALS_UNREADABLE })
      expect(activeHost).toBeNull()

      // 2. Starting one-tap pairing is allowed while unreadable, and cancelling leaves the failure intact.
      const started = await callRpc<{ ok: boolean; value?: { pairingId: string } }>(
        BOT_TELEGRAM_METHODS,
        'bots.telegram.startPairing',
        { botId: 'bot-maya', replaceTelegramBotId: TELEGRAM_BOT_ID },
        ctx
      )
      expect(started.ok).toBe(true)
      await callRpc(
        BOT_TELEGRAM_METHODS,
        'bots.telegram.cancelPairing',
        { pairingId: started.value!.pairingId },
        ctx
      )
      expect(await callRpc(BOT_TELEGRAM_METHODS, 'bots.telegram.state', null, ctx)).toEqual({
        ok: false,
        error: LOCAL_CONNECTOR_CREDENTIALS_UNREADABLE
      })

      // 4. A rejected token or unsealable secret store leaves the old file byte-for-byte untouched.
      const badToken = await callRpc(
        BOT_TELEGRAM_METHODS,
        'bots.telegram.connectToken',
        { botId: 'bot-maya', token: TELEGRAM_BAD_TOKEN, replaceTelegramBotId: TELEGRAM_BOT_ID },
        ctx
      )
      expect(badToken).toEqual({ ok: false, error: 'unauthorized' })
      expect(readFileSync(credPath).equals(corruptBytes)).toBe(true)
      expect(await callRpc(BOT_TELEGRAM_METHODS, 'bots.telegram.state', null, ctx)).toEqual({
        ok: false,
        error: LOCAL_CONNECTOR_CREDENTIALS_UNREADABLE
      })

      encryptionAvailable = false
      const unsealableToken = await callRpc(
        BOT_TELEGRAM_METHODS,
        'bots.telegram.connectToken',
        { botId: 'bot-maya', token: TELEGRAM_TOKEN, replaceTelegramBotId: TELEGRAM_BOT_ID },
        ctx
      )
      expect(unsealableToken).toEqual({
        ok: false,
        error: LOCAL_CONNECTOR_CREDENTIALS_UNREADABLE
      })
      expect(readFileSync(credPath).equals(corruptBytes)).toBe(true)
      expect(activeHost).toBeNull()
      encryptionAvailable = true

      // 5. Valid token re-save replaces unreadable bots.enc, starts the host, preserves owner, and clears failure.
      const recovered = await callRpc<{
        ok: boolean
        value?: { status: string; bot: { telegramBotId: string; ownerTelegramUserId?: string } }
      }>(
        BOT_TELEGRAM_METHODS,
        'bots.telegram.connectToken',
        { botId: 'bot-maya', token: TELEGRAM_TOKEN, replaceTelegramBotId: TELEGRAM_BOT_ID },
        ctx
      )
      expect(recovered).toMatchObject({
        ok: true,
        value: {
          status: 'claimed',
          bot: {
            telegramBotId: TELEGRAM_BOT_ID,
            ownerTelegramUserId: '5001'
          }
        }
      })
      expect(activeHost).not.toBeNull()

      const healthyState = await callRpc<
        | { ok: true; value: { bots: { telegramBotId: string; pollState: string }[] } }
        | { ok: false; error: string }
      >(BOT_TELEGRAM_METHODS, 'bots.telegram.state', null, ctx)
      expect(healthyState).toMatchObject({
        ok: true,
        value: {
          bots: [expect.objectContaining({ telegramBotId: TELEGRAM_BOT_ID })]
        }
      })

      // 6. One-tap pairing recovery also replaces unreadable bots.enc and starts the host.
      installed.stop()
      activeHost = null
      writeFileSync(credPath, Buffer.from([0x00, 0x01, 0x02, 0xff, 0xfe]))
      const installedPair = installTelegramHost({
        deps: {
          userDataPath: dir,
          credentialStore: new TelegramCredentialStore(credPath),
          apiBaseUrl: fake.baseUrl,
          getBots: () => bots,
          seam: () => null,
          host: () => ({}),
          updateBot: async (id, updater) => {
            bots = bots.map((entry) => (entry.id === id ? { ...entry, ...updater(entry) } : entry))
          }
        },
        onInstance: (service) => {
          activeHost = service
        },
        isEnabled: () => true
      })
      try {
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: real RpcContext wiring for Telegram one-tap recovery
        const pairCtx = {
          runtime: {
            get telegramHost() {
              return activeHost
            },
            telegramHostLifecycle: installedPair,
            getConnectorCloud: () => cloud,
            bots: ctx.runtime.bots
          }
        } as unknown as RpcContext
        expect(await callRpc(BOT_TELEGRAM_METHODS, 'bots.telegram.state', null, pairCtx)).toEqual({
          ok: false,
          error: LOCAL_CONNECTOR_CREDENTIALS_UNREADABLE
        })
        const pairStart = await callRpc<{
          ok: boolean
          value?: { pairingId: string; suggestedUsername: string }
        }>(
          BOT_TELEGRAM_METHODS,
          'bots.telegram.startPairing',
          { botId: 'bot-maya', replaceTelegramBotId: TELEGRAM_BOT_ID },
          pairCtx
        )
        expect(pairStart.ok).toBe(true)
        fake.completePairing(pairStart.value!.pairingId, {
          token: TELEGRAM_TOKEN,
          botUsername: pairStart.value!.suggestedUsername,
          ownerUserId: '5001',
          ownerName: 'Maya Lin',
          ownerUsername: 'mayalin'
        })
        const polled = await callRpc<{ ok: boolean; value?: { status: string } }>(
          BOT_TELEGRAM_METHODS,
          'bots.telegram.pollPairing',
          { pairingId: pairStart.value!.pairingId },
          pairCtx
        )
        expect(polled).toMatchObject({ ok: true, value: { status: 'connected' } })
        expect(activeHost).not.toBeNull()
        const afterPair = await callRpc<{ ok: boolean; value?: { bots: unknown[] } }>(
          BOT_TELEGRAM_METHODS,
          'bots.telegram.state',
          null,
          pairCtx
        )
        expect(afterPair.ok && afterPair.value?.bots).toHaveLength(1)
      } finally {
        installedPair.stop()
      }
    } finally {
      installed.stop()
      await fake.close()
    }
  })

  it('does not restart the host or fire onStateChanged on repeated state reads after a generic start failure (B1)', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    const dir = makeTempDir('local-connectors-b1-')
    const larkBot = makeBot({
      larkApps: [{ appId: LARK_APP_ID, region: 'feishu', botName: "Maya's agent" }]
    })
    const tgBot = makeBot({
      telegramBots: [{ telegramBotId: TELEGRAM_BOT_ID, botUsername: 'maya_agent_bot' }]
    })

    const larkStart = vi.fn().mockRejectedValue(new Error('disk_io_error'))
    const larkStop = vi.fn()
    const larkStateChanged = vi.fn()
    class FailingLarkService {
      start = larkStart
      stop = larkStop
    }
    const larkInstalled = installLarkHost({
      deps: {
        userDataPath: dir,
        getBots: () => [larkBot],
        seam: () => null,
        host: () => ({}),
        onStateChanged: larkStateChanged
      },
      onInstance: () => undefined,
      isEnabled: () => true,
      loadService: vi.fn().mockResolvedValue({
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test fake constructor whose start rejects
        LarkHostService: FailingLarkService as unknown as new () => LarkHostService
      })
    })

    const tgStart = vi.fn().mockRejectedValue(new Error('disk_io_error'))
    const tgStop = vi.fn()
    const tgStateChanged = vi.fn()
    class FailingTelegramService {
      start = tgStart
      stop = tgStop
    }
    const tgInstalled = installTelegramHost({
      deps: {
        userDataPath: dir,
        getBots: () => [tgBot],
        seam: () => null,
        host: () => ({}),
        onStateChanged: tgStateChanged
      },
      onInstance: () => undefined,
      isEnabled: () => true,
      loadService: vi.fn().mockResolvedValue({
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test fake constructor whose start rejects
        TelegramHostService: FailingTelegramService as unknown as new () => TelegramHostService
      })
    })

    try {
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: minimal RpcContext for B1 loop regression test
      const ctx = {
        runtime: {
          bots: { list: () => [larkBot, tgBot] },
          larkHost: null,
          larkHostLifecycle: larkInstalled,
          telegramHost: null,
          telegramHostLifecycle: tgInstalled
        }
      } as unknown as RpcContext

      for (let i = 0; i < 3; i += 1) {
        expect(await callRpc(BOT_LARK_METHODS, 'bots.lark.state', null, ctx)).toEqual({
          ok: false,
          error: LOCAL_CONNECTOR_HOST_START_FAILED
        })
        expect(await callRpc(BOT_TELEGRAM_METHODS, 'bots.telegram.state', null, ctx)).toEqual({
          ok: false,
          error: LOCAL_CONNECTOR_HOST_START_FAILED
        })
      }
      expect(larkStart).toHaveBeenCalledTimes(1)
      expect(larkStop).toHaveBeenCalledTimes(1)
      expect(larkStateChanged).not.toHaveBeenCalled()
      expect(tgStart).toHaveBeenCalledTimes(1)
      expect(tgStop).toHaveBeenCalledTimes(1)
      expect(tgStateChanged).not.toHaveBeenCalled()
    } finally {
      larkInstalled.stop()
      tgInstalled.stop()
    }
  })
})
