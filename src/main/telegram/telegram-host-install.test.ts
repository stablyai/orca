import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { BotSchema, type Bot } from '../../shared/bot-types'
import { BOT_TELEGRAM_OFF } from '../../shared/connector-bot-telegram-contract'
import { ORCA_CLOUD_TELEGRAM_CONNECTOR_FLAG } from '../../shared/orca-profiles/orca-cloud-capabilities'
import { createDefaultLocalOrcaProfile } from '../../shared/orca-profiles/orca-profiles'
import {
  initializeActiveTeamProfile,
  observeActiveTeamSession
} from '../orca-profiles/cloud-auth/active-team-capabilities'
import type { ExternalConversationSeam } from '../external-conversations/external-conversation-seam'
import type { RpcContext } from '../runtime/rpc/core'
import { BOT_TELEGRAM_METHODS } from '../runtime/rpc/methods/bots-telegram'
import { TelegramCredentialStore } from './telegram-credential-store'
import { installTelegramHost } from './telegram-host-install'
import { TelegramHostService } from './telegram-host-service'
import { TelegramStateStore } from './telegram-state-store'
import { connectTelegramWithToken } from './telegram-token-connect'

const bot = (withTelegram: boolean): Bot =>
  BotSchema.parse({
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
    updatedAt: 1,
    ...(withTelegram
      ? { telegramBots: [{ telegramBotId: '123456', botUsername: 'scout_a8f29c10fe_bot' }] }
      : {})
  })

describe('installTelegramHost', () => {
  const dirs: string[] = []
  const makeDir = (): string => {
    const dir = mkdtempSync(join(tmpdir(), 'telegram-host-install-'))
    dirs.push(dir)
    return dir
  }
  afterEach(() => {
    for (const dir of dirs.splice(0)) {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('stays completely dark when switch is OFF even with configured bots', async () => {
    const loadService = vi.fn()
    const onInstance = vi.fn()
    const installed = installTelegramHost({
      deps: {
        userDataPath: makeDir(),
        getBots: () => [bot(true)],
        seam: () => null,
        host: () => ({})
      },
      isEnabled: () => false,
      onInstance,
      loadService
    })
    expect(await installed.ensureStarted()).toEqual({ status: 'off' })
    expect(loadService).not.toHaveBeenCalled()
    expect(onInstance).not.toHaveBeenCalled()
  })

  it('defers loading until ensureStarted when no bot has Telegram configured', async () => {
    const start = vi.fn().mockResolvedValue(undefined)
    const stop = vi.fn()
    class FakeService {
      start = start
      stop = stop
    }
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test fake constructor for lazy loader check
    const Ctor = FakeService as unknown as new () => TelegramHostService
    const loadService = vi.fn().mockResolvedValue({ TelegramHostService: Ctor })
    const onInstance = vi.fn()
    const installed = installTelegramHost({
      deps: {
        userDataPath: makeDir(),
        getBots: () => [bot(false)],
        seam: () => null,
        host: () => ({})
      },
      isEnabled: () => true,
      onInstance,
      loadService
    })
    expect(loadService).not.toHaveBeenCalled()
    expect(await installed.ensureStarted({ ifConfigured: true })).toEqual({ status: 'idle' })
    expect(loadService).not.toHaveBeenCalled()
    const started = await installed.ensureStarted()
    expect(started.status).toBe('ready')
    expect(start).toHaveBeenCalledTimes(1)
    if (started.status === 'ready') {
      expect(onInstance).toHaveBeenCalledWith(started.host)
    }
    installed.stop()
    expect(stop).toHaveBeenCalledTimes(1)
    expect(onInstance).toHaveBeenLastCalledWith(null)
  })

  it('stops a host whose start failed, so its pollers do not outlive it', async () => {
    const stop = vi.fn()
    class FailingService {
      start = vi.fn().mockRejectedValue(new Error('connectors_disabled'))
      stop = stop
    }
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test fake constructor whose start rejects
    const Ctor = FailingService as unknown as new () => TelegramHostService
    const installed = installTelegramHost({
      deps: {
        userDataPath: makeDir(),
        getBots: () => [bot(false)],
        seam: () => null,
        host: () => ({})
      },
      isEnabled: () => true,
      onInstance: vi.fn(),
      loadService: vi.fn().mockResolvedValue({ TelegramHostService: Ctor })
    })
    expect(await installed.ensureStarted()).toEqual({
      status: 'failed',
      reason: 'host_start_failed'
    })
    expect(stop).toHaveBeenCalledTimes(1)
  })

  it('is ON by default with zero startup load when unconfigured, and stays OFF when explicitly disabled', async () => {
    const prev = process.env.ORCA_TELEGRAM_CONNECTOR
    const stateRpc = BOT_TELEGRAM_METHODS.find((m) => m.name === 'bots.telegram.state')!
    const runState = (lifecycle: ReturnType<typeof installTelegramHost>) =>
      stateRpc.handler(
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: null-param RPC invocation in test
        undefined as never,
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: minimal runtime stub for real bots.telegram.state wiring test
        {
          runtime: {
            telegramHost: null,
            telegramHostLifecycle: lifecycle
          }
        } as unknown as RpcContext
      )

    try {
      delete process.env.ORCA_TELEGRAM_CONNECTOR
      const defaultLoad = vi.fn()
      const defaultInstalled = installTelegramHost({
        deps: {
          userDataPath: makeDir(),
          getBots: () => [bot(false)],
          seam: () => null,
          host: () => ({})
        },
        onInstance: vi.fn(),
        loadService: defaultLoad
      })
      expect(await runState(defaultInstalled)).toEqual({ ok: true, value: { bots: [] } })
      expect(defaultLoad).not.toHaveBeenCalled()
      defaultInstalled.stop()

      for (const offValue of ['0', 'false']) {
        process.env.ORCA_TELEGRAM_CONNECTOR = offValue
        const offLoad = vi.fn()
        const offInstalled = installTelegramHost({
          deps: {
            userDataPath: makeDir(),
            getBots: () => [bot(true)],
            seam: () => null,
            host: () => ({})
          },
          onInstance: vi.fn(),
          loadService: offLoad
        })
        expect(await runState(offInstalled)).toEqual({ ok: false, error: BOT_TELEGRAM_OFF })
        expect(offLoad).not.toHaveBeenCalled()
        offInstalled.stop()
      }
    } finally {
      if (prev !== undefined) {
        process.env.ORCA_TELEGRAM_CONNECTOR = prev
      } else {
        delete process.env.ORCA_TELEGRAM_CONNECTOR
      }
    }
  })

  it('closes a running Telegram host when the cloud off-switch flips to false', async () => {
    const prev = process.env.ORCA_TELEGRAM_CONNECTOR
    const identity = {
      userId: 'user_test_tg_flip',
      cloudProfileId: 'cloud_test_tg_flip',
      email: 'tester@example.test',
      linkedAt: 1
    }
    const profile = { ...createDefaultLocalOrcaProfile(1), cloud: identity }
    const setFlag = async (flagValue: boolean | null): Promise<void> => {
      observeActiveTeamSession(
        '/orca',
        profile.id,
        flagValue === null
          ? undefined
          : {
              accessToken: 'access',
              refreshToken: 'refresh',
              expiresAt: 2,
              identity,
              capabilities: {
                flags: { [ORCA_CLOUD_TELEGRAM_CONNECTOR_FLAG]: flagValue },
                refreshedAt: 1
              }
            }
      )
      await Promise.resolve()
    }
    const start = vi.fn().mockResolvedValue(undefined)
    const stop = vi.fn()
    class FakeService {
      start = start
      stop = stop
      listBotStatuses = () => []
    }
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test fake constructor for cloud-switch lifecycle check
    const Ctor = FakeService as unknown as new () => TelegramHostService
    const onInstance = vi.fn()
    const stateRpc = BOT_TELEGRAM_METHODS.find((m) => m.name === 'bots.telegram.state')!

    delete process.env.ORCA_TELEGRAM_CONNECTOR
    initializeActiveTeamProfile('/orca', profile)
    await setFlag(null)
    const installed = installTelegramHost({
      deps: {
        userDataPath: makeDir(),
        getBots: () => [bot(true)],
        seam: () => null,
        host: () => ({})
      },
      onInstance,
      loadService: vi.fn().mockResolvedValue({ TelegramHostService: Ctor })
    })
    try {
      const started = await installed.ensureStarted()
      expect(started.status).toBe('ready')
      expect(start).toHaveBeenCalledTimes(1)
      expect(stop).not.toHaveBeenCalled()

      await setFlag(false)
      expect(stop).toHaveBeenCalledTimes(1)
      expect(onInstance).toHaveBeenLastCalledWith(null)
      expect(await installed.ensureStarted()).toEqual({ status: 'off' })
      expect(
        await stateRpc.handler(
          // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: null-param RPC invocation in test
          undefined as never,
          // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: minimal runtime stub for cloud off-switch RPC check
          {
            runtime: {
              telegramHost: started.status === 'ready' ? started.host : null,
              telegramHostLifecycle: installed
            }
          } as unknown as RpcContext
        )
      ).toEqual({ ok: false, error: BOT_TELEGRAM_OFF })
    } finally {
      installed.stop()
      await setFlag(null)
      if (prev !== undefined) {
        process.env.ORCA_TELEGRAM_CONNECTOR = prev
      } else {
        delete process.env.ORCA_TELEGRAM_CONNECTOR
      }
    }
  })

  it('fences an in-flight token setup when the cloud off-switch retires the host', async () => {
    const prev = process.env.ORCA_TELEGRAM_CONNECTOR
    const identity = {
      userId: 'user_test_tg_fence',
      cloudProfileId: 'cloud_test_tg_fence',
      email: 'tester@example.test',
      linkedAt: 1
    }
    const profile = { ...createDefaultLocalOrcaProfile(1), cloud: identity }
    const setFlag = async (flagValue: boolean | null): Promise<void> => {
      observeActiveTeamSession(
        '/orca',
        profile.id,
        flagValue === null
          ? undefined
          : {
              accessToken: 'access',
              refreshToken: 'refresh',
              expiresAt: 2,
              identity,
              capabilities: {
                flags: { [ORCA_CLOUD_TELEGRAM_CONNECTOR_FLAG]: flagValue },
                refreshedAt: 1
              }
            }
      )
      await Promise.resolve()
    }
    const dir = makeDir()
    const credStore = new TelegramCredentialStore(join(dir, 'bots.enc'))
    let activeWatchers = 0
    const watch = vi.fn(() => {
      activeWatchers += 1
      return () => {
        activeWatchers -= 1
      }
    })
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: minimal seam stub to observe bridge watch lifecycle
    const seamStub = { watch } as unknown as ExternalConversationSeam
    let enteredGetMe!: () => void
    const getMeEntered = new Promise<void>((resolve) => {
      enteredGetMe = resolve
    })
    let releaseGetMe!: () => void
    const getMeGate = new Promise<void>((resolve) => {
      releaseGetMe = resolve
    })
    const fetchFn: typeof fetch = async (input) => {
      const url = String(input)
      if (url.endsWith('/getMe')) {
        enteredGetMe()
        await getMeGate
        return new Response(
          JSON.stringify({
            ok: true,
            result: { id: 123456, is_bot: true, first_name: 'Scout', username: 'scout_fence_bot' }
          }),
          { status: 200, headers: { 'content-type': 'application/json' } }
        )
      }
      return new Response(JSON.stringify({ ok: true, result: { url: '' } }), {
        status: 200,
        headers: { 'content-type': 'application/json' }
      })
    }

    delete process.env.ORCA_TELEGRAM_CONNECTOR
    initializeActiveTeamProfile('/orca', profile)
    await setFlag(null)
    const installed = installTelegramHost({
      deps: {
        userDataPath: dir,
        getBots: () => [bot(false)],
        seam: () => seamStub,
        host: () => ({}),
        credentialStore: credStore,
        stateStore: new TelegramStateStore(join(dir, 'state.json')),
        fetchFn
      },
      onInstance: vi.fn(),
      loadService: async () => ({ TelegramHostService })
    })
    try {
      const started = await installed.ensureStarted()
      expect(started.status).toBe('ready')
      if (started.status !== 'ready') {
        return
      }
      expect(activeWatchers).toBe(1)
      const updateBot = vi.fn().mockResolvedValue(undefined)
      const pendingSetup = connectTelegramWithToken({
        host: started.host,
        updateBot,
        bot: bot(false),
        token: ['123456', `TEST_ONLY_fence_${'a'.repeat(20)}`].join(':'),
        fetchFn
      })
      await getMeEntered
      await setFlag(false)
      expect(activeWatchers).toBe(0)
      releaseGetMe()
      await expect(pendingSetup).rejects.toThrow(BOT_TELEGRAM_OFF)
      expect(started.host.getClient('123456')).toBeNull()
      expect(activeWatchers).toBe(0)
      expect(await credStore.getBot('123456')).toBeNull()
      expect(updateBot).not.toHaveBeenCalled()
    } finally {
      installed.stop()
      await setFlag(null)
      if (prev !== undefined) {
        process.env.ORCA_TELEGRAM_CONNECTOR = prev
      } else {
        delete process.env.ORCA_TELEGRAM_CONNECTOR
      }
    }
  })
})
