// Conformance driver for Feishu/Lark over real LarkHostService + FakeLarkServer.
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { vi } from 'vitest'
import type { Bot } from '../../../../shared/bot-types'
import { setSecretStore } from '../../../../shared/secure-storage/secret-store'
import { makeTestBot } from '../../../bots/bot.test-fixture'
import { AgentSessionAttachmentStore } from '../../../native-chat/agent-session-attachments/agent-session-attachment-store'
import { setAgentSessionAttachmentStore } from '../../../native-chat/agent-session-attachments/agent-session-attachment-store-registry'
import { FakeLarkServer } from '../../../lark/__tests__/fake-lark-server'
import { LarkCredentialStore } from '../../../lark/lark-credential-store'
import { LarkHostService } from '../../../lark/lark-host-service'
import { larkConversationExternalId } from '../../../lark/lark-message-text'
import { LarkStateStore } from '../../../lark/lark-state-store'
import { DESKTOP_CAPABILITIES } from './capabilities'
import type { ConformanceDriver, ConformanceDriverFactory, ScenarioSetup } from './contract'
import { buildLarkObservation } from './lark-driver-observe'
import {
  LARK_ACTOR_OPEN_IDS,
  LARK_APP_SCOUT,
  LARK_BOT_OPEN_ID,
  LARK_DM_CHAT_IDS,
  runLarkStep,
  type LarkStepContext
} from './lark-driver-steps'
import { createStubSeam } from './stub-seam'

const FIXED_START_MS = Date.UTC(2026, 11, 1, 12, 0, 0)
const SECRET_STORE_SLOT = Symbol.for('orca.host.secretStore')

let driverNonce = 0

export const larkDriverFactory: ConformanceDriverFactory = {
  adapter: 'lark',
  capabilities: DESKTOP_CAPABILITIES.lark,
  async create(setup?: ScenarioSetup): Promise<ConformanceDriver> {
    const runId = ++driverNonce
    const dir = mkdtempSync(join(tmpdir(), 'orca-conf-lark-'))
    const storeDir = mkdtempSync(join(tmpdir(), 'orca-conf-lark-attach-'))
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
    const server = new FakeLarkServer()
    server.registerApp({
      appId: LARK_APP_SCOUT,
      appSecret: 'sec_conf_scout',
      botOpenId: LARK_BOT_OPEN_ID,
      botName: 'Scout',
      activateStatus: 2
    })
    await server.start()

    const members = (setup?.members ?? ['member']).map((actor) => ({
      id: LARK_ACTOR_OPEN_IDS[actor],
      name: actor === 'member' ? 'Daniel Cho' : actor,
      source: 'lark' as const,
      workspaceId: LARK_APP_SCOUT
    }))
    let bot: Bot = makeTestBot({
      id: 'bot-scout',
      name: 'Scout',
      paused: Boolean(setup?.paused),
      members
    })
    let wakeService: (() => void) | undefined
    const seamCtrl = createStubSeam('lark', () => nowMs, {
      onRepliesSaved: () => wakeService?.()
    })
    const credPath = join(dir, 'apps.enc')
    const statePath = join(dir, 'lark-state.json')
    await new LarkCredentialStore(credPath).saveApp({
      appId: LARK_APP_SCOUT,
      appSecret: 'sec_conf_scout',
      region: 'lark',
      botId: 'bot-scout',
      ownerOpenId: LARK_ACTOR_OPEN_IDS.owner,
      ownerName: 'Maya Lin',
      botOpenId: LARK_BOT_OPEN_ID,
      botName: 'Scout'
    })

    const uploadedPayloads: string[] = []
    let deletedReactions = 0
    const slowGates = new Map<string, { promise: Promise<void>; resolve: () => void }>()
    const slowStarted = new Map<string, boolean>()
    const textsBeforeRelease = new Map<string, string[]>()
    const realFetch = globalThis.fetch.bind(globalThis)
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
      if (url.includes('/open-apis/im/v1/files') && init?.body instanceof FormData) {
        const file = init.body.get('file')
        if (file instanceof Blob) {
          uploadedPayloads.push(await file.text())
        }
      }
      if (url.includes('/reactions/') && init?.method === 'DELETE') {
        deletedReactions += 1
      }
      const resMatch = /\/open-apis\/im\/v1\/messages\/([^/]+)\/resources\/([^/?]+)/.exec(url)
      if (resMatch) {
        const msgId = decodeURIComponent(resMatch[1]!)
        const gate = slowGates.get(msgId)
        if (gate) {
          slowStarted.set(msgId, true)
          await gate.promise
        }
      }
      return realFetch(input, init)
    })

    const makeService = () =>
      new LarkHostService({
        userDataPath: dir,
        getBots: () => [bot],
        seam: () => seamCtrl.seam,
        host: () => ({}),
        replyJournal: () => seamCtrl.journal,
        credentialStore: new LarkCredentialStore(credPath),
        stateStore: new LarkStateStore(statePath),
        isEnabled: () => true,
        domainOverride: server.baseUrl,
        now: () => nowMs,
        outboxRetryBaseMs: 25
      })

    let service = makeService()
    wakeService = () => service.repliesFilled()
    await service.start()
    await server.waitForClient(LARK_APP_SCOUT)
    await vi.waitFor(() => {
      if (service.wsManager.getConnectionState(LARK_APP_SCOUT) !== 'connected') {
        throw new Error('waiting for Lark WS connected state')
      }
    })

    const refusedPromptIds = new Map<string, number>()
    const closedViaAckPromptIds = new Set<string>()
    const preRestartStatusIds = new Set<string>()
    let msgCounter = 0

    const stepCtx: LarkStepContext = {
      runId,
      dir,
      server,
      seamCtrl,
      threads: new Map(),
      conversations: new Map([
        ['dm_owner', larkConversationExternalId(LARK_APP_SCOUT, LARK_DM_CHAT_IDS.owner)],
        ['dm_member', larkConversationExternalId(LARK_APP_SCOUT, LARK_DM_CHAT_IDS.member)],
        ['dm_stranger', larkConversationExternalId(LARK_APP_SCOUT, LARK_DM_CHAT_IDS.stranger)]
      ]),
      promptMessageIds: new Map(),
      refusedPromptIds,
      closedViaAckPromptIds,
      preRestartStatusIds,
      slowGates,
      slowStarted,
      textsBeforeRelease,
      getService: () => service,
      getBot: () => bot,
      setBot: (next) => {
        bot = next
      },
      getNow: () => nowMs,
      advanceNow: (ms) => {
        nowMs += ms
      },
      nextMsgSeq: () => ++msgCounter,
      async stopService() {
        service.stop()
        await service.stateStore.flush()
      },
      async startService() {
        service = makeService()
        await service.start()
        await server.waitForClient(LARK_APP_SCOUT)
        await vi.waitFor(() => {
          if (service.wsManager.getConnectionState(LARK_APP_SCOUT) !== 'connected') {
            throw new Error('waiting for Lark WS connected state')
          }
        })
        await seamCtrl.flushLocalTurnReplies()
        await service.bridge.drainReplies(LARK_APP_SCOUT)
      }
    }

    return {
      adapter: 'lark',
      capabilities: DESKTOP_CAPABILITIES.lark,
      runStep: (step) => runLarkStep(stepCtx, step),
      async observe() {
        const wsState: string = service.wsManager.getConnectionState(LARK_APP_SCOUT)
        const health =
          wsState === 'conflict'
            ? 'conflict'
            : wsState === 'connected'
              ? 'connected'
              : wsState === 'failed'
                ? 'failed'
                : 'off'
        return buildLarkObservation(server.ops, server.reactions, seamCtrl, {
          uploadedPayloads,
          deletedReactionCount: () => deletedReactions,
          refusedPromptIds,
          closedViaAckPromptIds,
          preRestartStatusIds,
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
        fetchSpy.mockRestore()
        service.stop()
        await service.stateStore.flush().catch(() => undefined)
        await server.close()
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
