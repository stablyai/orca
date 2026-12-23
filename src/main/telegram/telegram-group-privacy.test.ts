// Real-wiring tests for automatic Telegram Group Privacy disable via FakeTelegramServer.
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type * as z from 'zod'
import { BotSchema, type Bot } from '../../shared/bot-types'
import type { ExternalConversationSeam } from '../external-conversations/external-conversation-seam'
import { FakeTelegramServer } from './__tests__/fake-telegram-server'
import { TelegramBotApiClient } from './telegram-bot-api'
import { TelegramCredentialStore } from './telegram-credential-store'
import { buildTelegramDiagnosticsBundle } from './telegram-diagnostics'
import { TelegramHostService } from './telegram-host-service'
import { createTelegramPairingClient } from './telegram-pairing-client'
import {
  clearActiveTelegramPairings,
  finishTelegramConnect,
  pollTelegramPairing,
  startTelegramPairing
} from './telegram-setup-service'
import { TelegramStateStore } from './telegram-state-store'

const FIXED_NOW_MS = 1_700_000_000_000
const FIXED_NOW_SEC = Math.floor(FIXED_NOW_MS / 1000)
const FIXED_ISO = '2026-12-10T00:00:00.000Z'
const SCOUT_TOKEN = ['800101', `TEST_ONLY_scout_${'x'.repeat(22)}`].join(':')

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

function makeBot(): Bot {
  return BotSchema.parse({
    id: 'bot-scout',
    name: 'Scout',
    hostId: 'local',
    folder: 'scout',
    folderWorkspaceId: 'ws-bot-scout',
    agent: 'claude',
    avatar: null,
    paused: false,
    notifications: { needsPermission: true, taskComplete: true, couldNotFinish: true },
    members: [],
    slack: null,
    linear: null,
    github: null,
    createdAt: FIXED_NOW_MS,
    updatedAt: FIXED_NOW_MS
  })
}

describe('Telegram Group Privacy auto-disable', () => {
  let dir = ''
  let fake: FakeTelegramServer
  let host: TelegramHostService
  let bots: Bot[]
  let seamStarts: { externalId: string; prompt: string; asker: string }[]

  const updateBot = async (id: string, updater: (saved: Bot) => Partial<Bot>) => {
    bots = bots.map((b) => (b.id === id ? { ...b, ...updater(b) } : b))
  }

  beforeEach(async () => {
    clearActiveTelegramPairings()
    dir = await mkdtemp(join(tmpdir(), 'orca-tg-privacy-'))
    fake = new FakeTelegramServer()
    await fake.start()
    bots = [makeBot()]
    seamStarts = []
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: minimal seam stub recording started turns
    const seamStub = {
      receipts: { known: () => false },
      watch: () => () => undefined,
      linkedChat: () => null,
      start: vi.fn(
        async (
          _h: unknown,
          key: { source: 'telegram'; externalId: string },
          _d: string,
          opts: { prompt: string; asker: { userId: string } }
        ) => {
          seamStarts.push({
            externalId: key.externalId,
            prompt: opts.prompt,
            asker: opts.asker.userId
          })
          return { conversation: key, initial: { outcome: 'accepted' as const } }
        }
      ),
      send: vi.fn(async () => ({ outcome: 'accepted' as const })),
      answer: vi.fn(async () => ({ outcome: 'accepted' as const })),
      cancel: vi.fn(async () => ({ outcome: 'accepted' as const }))
    } as unknown as ExternalConversationSeam

    host = new TelegramHostService({
      userDataPath: dir,
      getBots: () => bots,
      seam: () => seamStub,
      host: () => ({}),
      replyJournal: () => null,
      credentialStore: new TelegramCredentialStore(join(dir, 'bots.enc')),
      stateStore: new TelegramStateStore(join(dir, 'state.json')),
      isEnabled: () => true,
      apiBaseUrl: fake.baseUrl,
      now: () => FIXED_NOW_MS
    })
    await host.start()
  })

  afterEach(async () => {
    host.stop()
    await host.poller.stopAll()
    await host.stateStore.flush().catch(() => undefined)
    await fake.close()
    await rm(dir, { recursive: true, force: true })
  })

  async function pairScout(opts?: { canReadAllGroupMessages?: boolean; beforePoll?: () => void }) {
    const cloud = makeFakeCloud(fake.baseUrl)
    const pairingClient = createTelegramPairingClient({ cloud: () => cloud })
    const started = await startTelegramPairing(
      pairingClient,
      { id: 'bot-scout', name: 'Scout' },
      undefined,
      FIXED_NOW_MS
    )
    if (!started.ok) {
      throw new Error(started.error)
    }
    const username = started.value.suggestedUsername
    fake.registerBot(SCOUT_TOKEN, {
      id: 800101,
      is_bot: true,
      first_name: 'Scout',
      username,
      can_join_groups: true,
      can_read_all_group_messages: opts?.canReadAllGroupMessages ?? false,
      supports_inline_queries: false
    })
    opts?.beforePoll?.()
    fake.completePairing(started.value.pairingId, {
      token: SCOUT_TOKEN,
      botUsername: username,
      ownerUserId: '5001',
      ownerName: 'Maya Lin',
      ownerUsername: 'mayalin'
    })
    const connected = await pollTelegramPairing({
      pairingClient,
      host,
      updateBot,
      pairingId: started.value.pairingId,
      apiBaseUrl: fake.baseUrl,
      now: FIXED_NOW_MS
    })
    return { username, connected }
  }

  it('enables private topics and disables privacy on connect so owner plain @bot mentions start work while outsiders do not', async () => {
    const { username, connected } = await pairScout({ canReadAllGroupMessages: false })
    expect(connected.status).toBe('connected')
    await vi.waitFor(() => {
      expect(host.getCredential('800101')?.canReadAllGroupMessages).toBe(true)
      expect(host.getCredential('800101')?.hasTopicsEnabled).toBe(true)
    })
    expect(
      fake.recordedCalls.filter((c) => c.token === SCOUT_TOKEN && c.method === 'setMySettings')
    ).toEqual([
      {
        token: SCOUT_TOKEN,
        method: 'setMySettings',
        body: {
          can_read_all_group_messages: true,
          has_topics_enabled: true,
          allows_users_to_create_topics: true,
          has_topic_sidebar: true
        }
      }
    ])

    // Unauthorized group member's plain "@bot hi" gets a denial notice and starts no work.
    fake.pushUpdate(SCOUT_TOKEN, {
      update_id: 1,
      message: {
        message_id: 41,
        date: FIXED_NOW_SEC,
        chat: { id: -1005551, type: 'supergroup', title: 'Alpha Group' },
        from: { id: 6009, is_bot: false, first_name: 'Nora' },
        text: `@${username} hi`
      }
    })
    await vi.waitFor(() => {
      expect(
        fake.recordedCalls.some(
          (c) => c.method === 'sendMessage' && Number(c.body.chat_id) === -1005551
        )
      ).toBe(true)
    })
    expect(seamStarts).toHaveLength(0)

    // Owner's plain "@bot hi" in the same group starts work.
    fake.pushUpdate(SCOUT_TOKEN, {
      update_id: 2,
      message: {
        message_id: 42,
        date: FIXED_NOW_SEC + 1,
        chat: { id: -1005551, type: 'supergroup', title: 'Alpha Group' },
        from: {
          id: 5001,
          is_bot: false,
          first_name: 'Maya',
          last_name: 'Lin',
          username: 'mayalin'
        },
        text: `@${username} hi`
      }
    })
    await vi.waitFor(() => {
      expect(seamStarts).toHaveLength(1)
    })
    expect(seamStarts[0]).toMatchObject({
      externalId: 'telegram:800101:-1005551:chain:42',
      asker: '5001'
    })
  })

  it('calls setMySettings on host start only when saved privacy is not already off', async () => {
    fake.registerBot(SCOUT_TOKEN, {
      id: 800101,
      is_bot: true,
      first_name: 'Scout',
      username: 'scout_a8f29c10fe_bot',
      can_join_groups: true,
      can_read_all_group_messages: false,
      supports_inline_queries: false
    })
    await host.credentialStore.saveBot({
      telegramBotId: '800101',
      botToken: SCOUT_TOKEN,
      botUsername: 'scout_a8f29c10fe_bot',
      botName: 'Scout',
      botId: 'bot-scout',
      ownerUserId: '5001',
      ownerName: 'Maya Lin',
      ownerUsername: 'mayalin',
      canReadAllGroupMessages: false,
      hasTopicsEnabled: false,
      updatedAt: FIXED_ISO
    })
    const restarted = new TelegramHostService({
      userDataPath: dir,
      getBots: () => bots,
      seam: () => null,
      host: () => ({}),
      credentialStore: host.credentialStore,
      stateStore: new TelegramStateStore(join(dir, 'state-restart.json')),
      isEnabled: () => true,
      apiBaseUrl: fake.baseUrl,
      now: () => FIXED_NOW_MS
    })
    try {
      await restarted.start()
      await restarted.start()
      await vi.waitFor(() => {
        expect(restarted.getCredential('800101')?.canReadAllGroupMessages).toBe(true)
      })
      expect(restarted.getCredential('800101')?.hasTopicsEnabled).toBe(false)
      expect(
        fake.recordedCalls.filter((c) => c.token === SCOUT_TOKEN && c.method === 'setMySettings')
      ).toEqual([
        { token: SCOUT_TOKEN, method: 'setMySettings', body: { can_read_all_group_messages: true } }
      ])
    } finally {
      restarted.stop()
      await restarted.poller.stopAll()
    }

    // Subsequent launch and reconnect of the same bot skip topic flags so turning them off in BotFather sticks.
    const pendingSettings: Promise<unknown>[] = []
    const trackedFetch: typeof fetch = (input, init) => {
      const p = fetch(input, init)
      if (String(input).includes('/setMySettings')) {
        pendingSettings.push(p)
      }
      return p
    }
    const nextLaunch = new TelegramHostService({
      userDataPath: dir,
      getBots: () => bots,
      seam: () => null,
      host: () => ({}),
      credentialStore: host.credentialStore,
      stateStore: new TelegramStateStore(join(dir, 'state-next.json')),
      isEnabled: () => true,
      apiBaseUrl: fake.baseUrl,
      fetchFn: trackedFetch,
      now: () => FIXED_NOW_MS
    })
    try {
      await nextLaunch.start()
      await vi.waitFor(
        () => {
          expect(nextLaunch.getPollerDiagnostics('800101')?.pollState).toBe('connected')
        },
        { timeout: 5000 }
      )
      const reconnected = await finishTelegramConnect({
        host: nextLaunch,
        updateBot,
        input: {
          botId: 'bot-scout',
          token: SCOUT_TOKEN,
          ownerUserId: '5001',
          replaceTelegramBotId: '800101'
        },
        apiBaseUrl: fake.baseUrl,
        fetchFn: trackedFetch
      })
      expect(reconnected.status).toBe('connected')
      // Drain microtasks, any in-flight setMySettings call, and a real server round-trip before asserting none was sent.
      await nextLaunch.getClient('800101')?.getMe()
      await Promise.allSettled(pendingSettings)
      expect(pendingSettings).toHaveLength(0)
      expect(
        fake.recordedCalls.filter((c) => c.token === SCOUT_TOKEN && c.method === 'setMySettings')
      ).toHaveLength(1)
    } finally {
      nextLaunch.stop()
      await nextLaunch.poller.stopAll()
    }
  })

  it('ignores a delayed setMySettings completion after the connection is replaced by a reconnect', async () => {
    let releaseStaleSettings = () => {}
    let settingsStarted = () => {}
    const staleStarted = new Promise<void>((resolve) => {
      settingsStarted = resolve
    })
    let staleSettingsPromise: Promise<boolean> | null = null
    const origSetMySettings = TelegramBotApiClient.prototype.setMySettings
    const setMySettingsSpy = vi
      .spyOn(TelegramBotApiClient.prototype, 'setMySettings')
      .mockImplementation(function (this: TelegramBotApiClient, params) {
        const promise = origSetMySettings.call(this, params)
        staleSettingsPromise ??= promise
        return promise
      })
    let heldFirst = false
    const delayedFetch: typeof fetch = async (input, init) => {
      if (!heldFirst && String(input).includes('/setMySettings')) {
        heldFirst = true
        settingsStarted()
        await new Promise<void>((resolve) => {
          releaseStaleSettings = resolve
        })
        return new Response(JSON.stringify({ ok: true, result: true }), {
          status: 200,
          headers: { 'content-type': 'application/json' }
        })
      }
      return fetch(input, init)
    }
    const racedHost = new TelegramHostService({
      userDataPath: dir,
      getBots: () => bots,
      seam: () => null,
      host: () => ({}),
      credentialStore: new TelegramCredentialStore(join(dir, 'bots-race.enc')),
      stateStore: new TelegramStateStore(join(dir, 'state-race.json')),
      isEnabled: () => true,
      apiBaseUrl: fake.baseUrl,
      fetchFn: delayedFetch,
      now: () => FIXED_NOW_MS
    })
    try {
      await racedHost.start()
      fake.registerBot(SCOUT_TOKEN, {
        id: 800101,
        is_bot: true,
        first_name: 'Scout',
        username: 'scout_a8f29c10fe_bot',
        can_join_groups: true,
        can_read_all_group_messages: false,
        has_topics_enabled: false,
        supports_inline_queries: false
      })
      const first = await finishTelegramConnect({
        host: racedHost,
        updateBot,
        input: { botId: 'bot-scout', token: SCOUT_TOKEN, ownerUserId: '5001' },
        apiBaseUrl: fake.baseUrl,
        fetchFn: delayedFetch
      })
      expect(first.status).toBe('connected')
      await staleStarted

      // User turned topics off in BotFather and reconnected before connection A's setMySettings finished.
      fake.setCanReadAllGroupMessages(SCOUT_TOKEN, true)
      const reconnected = await finishTelegramConnect({
        host: racedHost,
        updateBot,
        input: {
          botId: 'bot-scout',
          token: SCOUT_TOKEN,
          ownerUserId: '5001',
          replaceTelegramBotId: '800101'
        },
        apiBaseUrl: fake.baseUrl,
        fetchFn: delayedFetch
      })
      expect(reconnected.status).toBe('connected')
      expect(racedHost.getCredential('800101')?.hasTopicsEnabled).toBe(false)

      // Connection A's delayed response arrives now; wait for its setMySettings promise (and its .then handler) to settle.
      releaseStaleSettings()
      expect(staleSettingsPromise).not.toBeNull()
      await staleSettingsPromise
      expect((await racedHost.credentialStore.getBot('800101'))?.hasTopicsEnabled).toBe(false)
      expect(racedHost.getCredential('800101')?.hasTopicsEnabled).toBe(false)
    } finally {
      releaseStaleSettings()
      setMySettingsSpy.mockRestore()
      racedHost.stop()
      await racedHost.poller.stopAll()
    }
  })

  it('falls back to disabling group privacy and logs once when Telegram rejects a topic flag with 400', async () => {
    const { connected } = await pairScout({
      canReadAllGroupMessages: false,
      beforePoll: () => {
        fake.injectNextError(SCOUT_TOKEN, 'setMySettings', {
          status: 400,
          errorCode: 400,
          description: 'Bad Request: TOPIC_SIDEBAR_UNSUPPORTED'
        })
      }
    })
    expect(connected.status).toBe('connected')
    await vi.waitFor(() => {
      expect(host.getCredential('800101')?.canReadAllGroupMessages).toBe(true)
    })
    expect(host.getCredential('800101')?.hasTopicsEnabled).toBeUndefined()
    expect(host.getPollerDiagnostics('800101')?.apiErrors).toHaveLength(1)
    expect(
      fake.recordedCalls
        .filter((c) => c.token === SCOUT_TOKEN && c.method === 'setMySettings')
        .map((c) => c.body)
    ).toEqual([
      {
        can_read_all_group_messages: true,
        has_topics_enabled: true,
        allows_users_to_create_topics: true,
        has_topic_sidebar: true
      },
      { can_read_all_group_messages: true }
    ])
  })

  it('does not break connect or start when setMySettings fails and logs only in redacted diagnostics', async () => {
    const consoleLines: string[] = []
    const spies = (['log', 'warn', 'error', 'info'] as const).map((level) =>
      vi.spyOn(console, level).mockImplementation((...args: unknown[]) => {
        consoleLines.push(args.map(String).join(' '))
      })
    )
    try {
      const { connected } = await pairScout({
        canReadAllGroupMessages: false,
        beforePoll: () => {
          fake.injectNextError(SCOUT_TOKEN, 'setMySettings', {
            status: 400,
            errorCode: 400,
            description: `Bad Request for bot${SCOUT_TOKEN}`
          })
          fake.injectNextError(SCOUT_TOKEN, 'setMySettings', {
            status: 400,
            errorCode: 400,
            description: `Bad Request for bot${SCOUT_TOKEN}`
          })
        }
      })
      expect(connected.status).toBe('connected')
      if (connected.status === 'connected') {
        expect(connected.bot.canReadAllGroupMessages).toBe(false)
      }

      await vi.waitFor(() => {
        expect(host.getPollerDiagnostics('800101')?.apiErrors).toEqual([
          expect.objectContaining({
            method: 'setMySettings',
            httpStatus: 400,
            errorCode: 400,
            kind: 'api_error'
          })
        ])
      })
      const connectBundle = buildTelegramDiagnosticsBundle({
        telegramBotId: '800101',
        credential: host.getCredential('800101'),
        poller: host.getPollerDiagnostics('800101'),
        now: new Date(FIXED_NOW_MS)
      })
      expect(connectBundle.recentApiErrors).toContainEqual(
        expect.objectContaining({
          method: 'setMySettings',
          httpStatus: 400,
          errorCode: 400,
          kind: 'api_error'
        })
      )
      const secretPart = SCOUT_TOKEN.split(':')[1]!
      expect(JSON.stringify(connectBundle)).not.toContain(secretPart)
      expect(consoleLines.join('\n')).not.toContain(secretPart)

      host.stop()
      await host.poller.stopAll()
      fake.injectNextError(SCOUT_TOKEN, 'setMySettings', {
        status: 403,
        errorCode: 403,
        description: `Forbidden for bot${SCOUT_TOKEN}`
      })
      const restarted = new TelegramHostService({
        userDataPath: dir,
        getBots: () => bots,
        seam: () => null,
        host: () => ({}),
        credentialStore: host.credentialStore,
        stateStore: new TelegramStateStore(join(dir, 'state-restart-err.json')),
        isEnabled: () => true,
        apiBaseUrl: fake.baseUrl,
        now: () => FIXED_NOW_MS
      })
      try {
        await restarted.start()
        await vi.waitFor(
          () => {
            expect(restarted.getPollerDiagnostics('800101')?.pollState).toBe('connected')
            expect(restarted.getPollerDiagnostics('800101')?.apiErrors).toContainEqual(
              expect.objectContaining({
                method: 'setMySettings',
                httpStatus: 403,
                errorCode: 403,
                kind: 'api_error'
              })
            )
          },
          { timeout: 5000 }
        )
        expect(restarted.getCredential('800101')?.canReadAllGroupMessages).toBe(false)
        const startBundle = buildTelegramDiagnosticsBundle({
          telegramBotId: '800101',
          credential: restarted.getCredential('800101'),
          poller: restarted.getPollerDiagnostics('800101'),
          now: new Date(FIXED_NOW_MS)
        })
        expect(JSON.stringify(startBundle)).not.toContain(secretPart)
        expect(consoleLines.join('\n')).not.toContain(secretPart)
      } finally {
        restarted.stop()
        await restarted.poller.stopAll()
      }
    } finally {
      spies.forEach((s) => s.mockRestore())
    }
  })
})
