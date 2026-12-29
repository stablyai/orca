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
