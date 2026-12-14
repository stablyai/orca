import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, vi } from 'vitest'
import type { Automation } from '../../shared/automations/automation-definition'
import type { OrcaSessionId } from '../../shared/agent-session/identity/orca-session-address'
import { setStructuredAgentSessionHost } from '../native-chat/agent-session-wire/host/structured-agent-session-registry'
import {
  createQueuedMessageTestRig,
  type QueuedMessageTestRig
} from '../native-chat/agent-session-wire/host/testing/structured-agent-session-queued-message-rig.test-fixture'
import { eventually } from '../native-chat/agent-session-wire/host/testing/structured-agent-session-queued-message-rig-provider.test-fixture'
import { OrchestrationDb } from '../runtime/orchestration/db/orchestration-db'
import { BotItemWriteRevisions } from './bot-item-write-revisions'
import { BotItemsStore } from './bot-items-store'
import type { TabPerson } from './team-share/teammate-rules'
import {
  asRuntime,
  asyncItemsRemote,
  attachChat,
  botLoc,
  HOME,
  HOME_FOLDER_ID,
  makeBot,
  TASK_CHAT
} from './bot-finished-chat-close.test-fixture'

type FinishedChatHarnessState = {
  rig?: QueuedMessageTestRig
  db?: OrchestrationDb
  itemsStore?: BotItemsStore
  tmpDir?: string
}

export function createFinishedChatHarness() {
  const state: FinishedChatHarnessState = {}

  async function dispose(): Promise<void> {
    setStructuredAgentSessionHost(null)
    await state.rig?.dispose()
    state.db?.close()
    state.itemsStore?.dispose()
    void (state.tmpDir && rmSync(state.tmpDir, { recursive: true, force: true }))
    state.rig = state.db = state.itemsStore = state.tmpDir = undefined
  }

  async function setup(sessionId: OrcaSessionId = TASK_CHAT, now?: () => number) {
    const tmpDir = (state.tmpDir = mkdtempSync(join(tmpdir(), 'orca-finished-chat-')))
    const d = (state.db = new OrchestrationDb(join(tmpDir, 'orchestration.db')))
    const store = (state.itemsStore = BotItemsStore.open(join(tmpDir, 'bot-items.sqlite')))
    const r = (state.rig = await createQueuedMessageTestRig({
      sessionId,
      location: botLoc(),
      now,
      restartable: true
    }))
    setStructuredAgentSessionHost(r.host)
    await eventually(() =>
      expect(r.host.collaboratorsForTests().sessions.get(sessionId)?.child?.phase).toBe('ready')
    )
    await r.host.setSessionTabVisibility(sessionId, true)
    expect(await attachChat(r.host, HOME, 'thread-home')).toMatchObject({ ok: true })
    await r.host.setSessionTabVisibility(HOME, true)
    const bot = makeBot(HOME)
    const automations: Automation[] = []
    const itemWrites = new BotItemWriteRevisions()
    let onItemsRead: (() => void) | undefined
    let linkedSessions = new Set<string>()
    const tabPeople = new Map<string, TabPerson[]>()
    let lookSessions = new Set<string>()
    const emptyRuns = (): { sessionId: string; startedAt: number; endedAt?: number }[] => []
    const bg = {
      tidy: new Set<string>(),
      lookRuns: emptyRuns(),
      tidyRuns: emptyRuns(),
      bots: [bot],
      folders: [{ id: HOME_FOLDER_ID, folderPath: '/tmp/bots/finish-bot' }]
    }
    const runtime = asRuntime({
      ensureStructuredAgentSessionHost: async () => {},
      bots: { list: () => bg.bots, assertEnabled: () => {} },
      requireStore: () => ({
        getFolderWorkspaces: () => bg.folders,
        getBots: () => bg.bots,
        getBotsIncludingPending: () => bg.bots
      }),
      chatTabPeople: (id: string) => tabPeople.get(id) ?? ['owner'],
      chatTabPersonOf: () => 'owner' as const,
      closeChatTabs: async () => ({ hostList: true }),
      captureStructuredAgentSessionPresentation: () => ({ raw: null, saved: [] }),
      currentLocalStructuredSessionPresentation: () => null,
      retireStructuredAgentSessionTabFromSnapshot: vi.fn(),
      removeCapturedStructuredSessionSavedTabs: vi.fn(),
      publishStructuredAgentSessionTab: async ({ sessionId: sid }: { sessionId: string }) => {
        await r.host.setSessionTabVisibility(sid, true)
      },
      focusLaunchedChatInHostWindow: vi.fn(),
      getExistingOrchestrationDb: () => d,
      getOrchestrationDb: () => d,
      listAutomations: () => automations,
      lookAround: {
        botOfLook: (id: string) => (lookSessions.has(id) ? bot.id : null),
        botOfTidyUp: (id: string) => (bg.tidy.has(id) ? bot.id : null),
        get: () => ({
          runs: bg.lookRuns,
          suggestions: [],
          dismissals: [],
          tidyUp: { runs: bg.tidyRuns }
        })
      },
      getExternalConversationSeam: () => ({
        linkForSession: (id: string) => (linkedSessions.has(id) ? { sessionId: id } : undefined)
      }),
      botItems: {
        itemWrites,
        existingStore: async () => asyncItemsRemote(store, () => onItemsRead?.())
      }
    })
    return {
      tabPeople,
      rig: r,
      db: d,
      store,
      bot,
      runtime,
      automations,
      itemWrites,
      bg,
      setOnItemsRead: (fn: (() => void) | undefined) => {
        onItemsRead = fn
      },
      setLinked: (ids: string[]) => {
        linkedSessions = new Set(ids)
      },
      setLook: (ids: string[]) => {
        lookSessions = new Set(ids)
      }
    }
  }

  const background = (r: QueuedMessageTestRig, id = TASK_CHAT) =>
    r.host.setSessionTabVisibility(id, false, undefined, { background: true })

  return { state, setup, background, dispose }
}
