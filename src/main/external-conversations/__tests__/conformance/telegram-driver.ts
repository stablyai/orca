// Conformance driver for Telegram over real TelegramHostService + FakeTelegramServer.
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { vi } from 'vitest'
import type { Bot } from '../../../../shared/bot-types'
import { setSecretStore } from '../../../../shared/secure-storage/secret-store'
import { makeTestBot } from '../../../bots/bot.test-fixture'
import { AgentSessionAttachmentStore } from '../../../native-chat/agent-session-attachments/agent-session-attachment-store'
import { setAgentSessionAttachmentStore } from '../../../native-chat/agent-session-attachments/agent-session-attachment-store-registry'
import { FakeTelegramServer } from '../../../telegram/__tests__/fake-telegram-server'
import { TelegramCredentialStore } from '../../../telegram/telegram-credential-store'
import { TelegramHostService } from '../../../telegram/telegram-host-service'
import { TelegramStateStore } from '../../../telegram/telegram-state-store'
import { DESKTOP_CAPABILITIES } from './capabilities'
import type { ConformanceDriver, ConformanceDriverFactory, ScenarioSetup } from './contract'
import { createStubSeam } from './stub-seam'
import {
  buildTelegramObservation,
  extractInlineCallbackData,
  type TelegramSentRecord
} from './telegram-driver-observe'
import {
  runTelegramStep,
  TG_ACTOR_IDS,
  TG_BOT_ID,
  TG_BOT_USERNAME,
  type TelegramStepContext
} from './telegram-driver-steps'

const FIXED_START_MS = Date.UTC(2026, 11, 1, 12, 0, 0)
const FIXED_ISO = '2026-12-01T12:00:00.000Z'
const SECRET_STORE_SLOT = Symbol.for('orca.host.secretStore')
const FAKE_TOKEN = [TG_BOT_ID, `TEST_ONLY_conf_${'x'.repeat(22)}`].join(':')

let driverNonce = 0

function parseJsonBody(body: unknown): Record<string, unknown> {
  if (typeof body !== 'string') {
    return {}
  }
  try {
    const parsed: unknown = JSON.parse(body)
    if (typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed)) {
      return Object.fromEntries(Object.entries(parsed))
    }
  } catch {}
  return {}
}

export const telegramDriverFactory: ConformanceDriverFactory = {
  adapter: 'telegram',
  capabilities: DESKTOP_CAPABILITIES.telegram,
  async create(setup?: ScenarioSetup): Promise<ConformanceDriver> {
    const runId = ++driverNonce
    const dir = mkdtempSync(join(tmpdir(), 'orca-conf-tg-'))
    const storeDir = mkdtempSync(join(tmpdir(), 'orca-conf-tg-attach-'))
    const prevSecretStore = Object.getOwnPropertyDescriptor(globalThis, SECRET_STORE_SLOT)
    setSecretStore({
      isEncryptionAvailable: () => false,
      describeProtectionGap: () => null,
      encryptString: () => {
        throw new Error('unused')
      },
      decryptString: () => {
        throw new Error('unused')
      }
    })
    setAgentSessionAttachmentStore(
      new AgentSessionAttachmentStore(storeDir, { hasSession: () => true })
    )

    let nowMs = FIXED_START_MS
    const fake = new FakeTelegramServer()
    await fake.start()
    fake.registerBot(FAKE_TOKEN, {
      id: Number(TG_BOT_ID),
      is_bot: true,
      first_name: 'Scout',
      username: TG_BOT_USERNAME,
      can_join_groups: true,
      can_read_all_group_messages: true,
      supports_inline_queries: false
    })

    const members = (setup?.members ?? ['member']).map((actor) => ({
      id: String(TG_ACTOR_IDS[actor]),
      name: actor === 'member' ? 'Daniel Cho' : actor,
      source: 'telegram' as const,
      workspaceId: TG_BOT_ID
    }))
    let bot: Bot = makeTestBot({
      id: 'bot-scout',
      name: 'Scout',
      paused: Boolean(setup?.paused),
      members
    })
    let wakeHost: (() => void) | undefined
    const seamCtrl = createStubSeam('telegram', () => nowMs, {
      onRepliesSaved: () => wakeHost?.()
    })
    const sentRecords: TelegramSentRecord[] = []
    const promptIdByCallbackQueryId = new Map<string, string>()
    const preRestartStatusMessageIds = new Set<number>()
    const slowGates = new Map<string, { promise: Promise<void>; resolve: () => void }>()
    const slowStarted = new Map<string, boolean>()
    const textsBeforeRelease = new Map<string, string[]>()
    const pendingPromptMeta = new Map<
      string,
      { summary: string; options: readonly { id: string }[] }
    >()

    const realFetch = globalThis.fetch.bind(globalThis)
    const wrappedFetch: typeof fetch = async (input, init) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
      const slowMatch = /\/file\/bot[^/]+\/slow\/([^/]+)\.png$/.exec(url)
      if (slowMatch) {
        const msgKey = slowMatch[1]!
        const gate = slowGates.get(msgKey)
        if (gate) {
          slowStarted.set(msgKey, true)
          await gate.promise
        }
      }
      const res = await realFetch(input, init)
      if (url.endsWith('/sendMessage')) {
        const cloned = res.clone()
        const reqBody = parseJsonBody(init?.body)
        const payload = parseJsonBody(await cloned.text())
        const resultObj =
          typeof payload.result === 'object' && payload.result !== null ? payload.result : null
        const messageId =
          resultObj && 'message_id' in resultObj && typeof resultObj.message_id === 'number'
            ? resultObj.message_id
            : 0
        const text = typeof reqBody.text === 'string' ? reqBody.text : ''
        const callbackData = extractInlineCallbackData(reqBody.reply_markup)
        const isStatus = callbackData.some((d) => d.startsWith('s:'))
        let promptId: string | undefined
        if (callbackData.some((d) => d.startsWith('p:'))) {
          for (const [id, meta] of pendingPromptMeta) {
            if (text.includes(meta.summary)) {
              promptId = id
            }
          }
        }
        sentRecords.push({
          callIndex: fake.recordedCalls.length - 1,
          messageId,
          text,
          callbackData,
          hasKeyboard: callbackData.length > 0,
          isStatus,
          promptId
        })
      }
      return res
    }

    const credPath = join(dir, 'bots.enc')
    const statePath = join(dir, 'state.json')
    const makeHost = () =>
      new TelegramHostService({
        userDataPath: dir,
        getBots: () => [bot],
        seam: () => seamCtrl.seam,
        host: () => ({}),
        replyJournal: () => seamCtrl.journal,
        credentialStore: new TelegramCredentialStore(credPath),
        stateStore: new TelegramStateStore(statePath),
        isEnabled: () => true,
        apiBaseUrl: fake.baseUrl,
        fetchFn: wrappedFetch,
        now: () => nowMs
      })

    let host = makeHost()
    wakeHost = () => host.repliesFilled()
    await host.start()
    await host.attachBot({
      telegramBotId: TG_BOT_ID,
      botToken: FAKE_TOKEN,
      botUsername: TG_BOT_USERNAME,
      botName: 'Scout',
      botId: 'bot-scout',
      ownerUserId: String(TG_ACTOR_IDS.owner),
      ownerName: 'Maya Lin',
      ownerUsername: 'mayalin',
      canReadAllGroupMessages: true,
      updatedAt: FIXED_ISO
    })

    const stepCtx: TelegramStepContext = {
      runId,
      dir,
      token: FAKE_TOKEN,
      fake,
      seamCtrl,
      sentRecords,
      promptIdByCallbackQueryId,
      preRestartStatusMessageIds,
      slowGates,
      slowStarted,
      textsBeforeRelease,
      pendingPromptMeta,
      threads: new Map(),
      conversations: new Map([
        ['dm_owner', `telegram:${TG_BOT_ID}:${TG_ACTOR_IDS.owner}:dm`],
        ['dm_member', `telegram:${TG_BOT_ID}:${TG_ACTOR_IDS.member}:dm`],
        ['dm_stranger', `telegram:${TG_BOT_ID}:${TG_ACTOR_IDS.stranger}:dm`]
      ]),
      getHost: () => host,
      getBot: () => bot,
      setBot: (next) => {
        bot = next
      },
      getNow: () => nowMs,
      advanceNow: (ms) => {
        nowMs += ms
      },
      async stopHost() {
        for (const rec of sentRecords) {
          if (rec.isStatus) {
            preRestartStatusMessageIds.add(rec.messageId)
          }
        }
        host.stop()
        await host.poller.stopAll()
        await host.stateStore.flush().catch(() => undefined)
      },
      async startHost() {
        host = makeHost()
        await host.start()
        await seamCtrl.flushLocalTurnReplies()
        await host.bridge.drainReplies(TG_BOT_ID)
        if (preRestartStatusMessageIds.size > 0) {
          await vi
            .waitFor(
              () => {
                if (host.stateStore.listPendingStatusMessages(TG_BOT_ID).length > 0) {
                  throw new Error('waiting for out-of-band Telegram orphan status sweep')
                }
              },
              { timeout: 1_500, interval: 10 }
            )
            .catch(() => undefined)
        }
      }
    }

    return {
      adapter: 'telegram',
      capabilities: DESKTOP_CAPABILITIES.telegram,
      runStep: (step) => runTelegramStep(stepCtx, step),
      async observe() {
        const pollState = host.getPollerDiagnostics(TG_BOT_ID)?.pollState
        const health =
          pollState === 'conflict'
            ? 'conflict'
            : pollState === 'failed' || pollState === 'auth_error'
              ? 'failed'
              : pollState === 'connected'
                ? 'connected'
                : 'off'
        return buildTelegramObservation(fake.recordedCalls, seamCtrl, {
          sentRecords,
          promptIdByCallbackToken: promptIdByCallbackQueryId,
          preRestartStatusMessageIds,
          textsBeforeDownloadRelease: textsBeforeRelease,
          slowDownloadStarted: slowStarted,
          health: () => health
        })
      },
      async cleanup() {
        for (const gate of slowGates.values()) {
          gate.resolve()
        }
        seamCtrl.dispose()
        host.stop()
        await host.poller.stopAll()
        await host.stateStore.flush().catch(() => undefined)
        await fake.close()
        setAgentSessionAttachmentStore(null)
        Object.defineProperty(
          globalThis,
          SECRET_STORE_SLOT,
          prevSecretStore ?? { value: undefined, writable: true, configurable: true }
        )
        rmSync(dir, { recursive: true, force: true })
        rmSync(storeDir, { recursive: true, force: true })
      }
    }
  }
}
