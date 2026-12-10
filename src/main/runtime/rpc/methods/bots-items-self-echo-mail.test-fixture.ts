// The rig for item mail to a bot's chats: real item, orchestration and journal SQLite stores, a
// chat host whose records, closed tabs, unreadable reads and /clear successors a test can set, and
// the runtime sendBotItemMail reads.
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { agentSessionConversationView } from '../../../../shared/agent-session/lifecycle/leases/agent-session-conversation-view'
import { codexProviderHandle } from '../../../../shared/agent-session/lifecycle/provider-handles/agent-session-provider-handle-encoding'
import type { AgentJournalRenderItem } from '../../../../shared/agent-session/journal/agent-session-journal-types'
import type { AgentJournalBotItemNoteItem } from '../../../../shared/bots/bot-item-note'
import { folderWorkspaceKey } from '../../../../shared/workspace/identity/workspace-scope'
import { BotItemsStore } from '../../../bots/bot-items-store'
import { createTrackedJournalOpener } from '../../../native-chat/agent-session-journal/store-lifecycle/journal-host-database-test-support'
import { structuredAgentStartJournal } from '../../../native-chat/agent-session-wire/acquisition/structured-agent-start-journal'
import type { StructuredAgentSessionHost } from '../../../native-chat/agent-session-wire/host/structured-agent-session-host'
import type {
  StructuredAgentSessionHostDeps,
  StructuredAgentSessionHostSession
} from '../../../native-chat/agent-session-wire/host/structured-agent-session-host-types'
import {
  getStructuredAgentSessionHost,
  setStructuredAgentSessionHost
} from '../../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import { agentSessionRecordFixture } from '../../../native-chat/testing/agent-session-record-test-fixture'
import { openTestAgentSessionDatabase } from '../../agent-session/records/agent-session-record-store-test-harness'
import { OrchestrationDb } from '../../orchestration/db/orchestration-db'
import { createChatOrcaSessionIdResolver } from '../../orchestration/addressing/session-lineage/canonical-orca-session-id'
import type { OrcaRuntimeService } from '../../orca-runtime'

export const HOME = '54889ba4-947c-4531-8221-8ab6aea262a9'
export const SIBLING = 'eae99fff-0cb1-49a9-877d-b90ceb29375a'
export const THREAD = '2b86d615-52cf-490c-9514-563960ec11d0'
const OTHER_BOT_CHAT = '9745ea23-ea63-43d8-9a38-7ac457e021b7'
// A chat whose record is gone: its item mail falls back to Home Chat.
const GONE = '0f4b1c9e-2f6a-4d1b-9c55-7a3e5f0d8b21'
// A /clear successor of the thread chat whose record has not loaded.
export const THREAD_UNLOADED = 'd3c2b1a0-7e6f-4a5b-9c8d-1e2f3a4b5c6d'
// The thread chat's /clear lineage when it has one: THREAD → THREAD_NEXT → THREAD_TIP.
export const THREAD_NEXT = '5a4b3c2d-1e0f-4a9b-8c7d-6e5f4a3b2c1d'
export const THREAD_TIP = '8f7e6d5c-4b3a-4c2d-9e1f-0a9b8c7d6e5f'

export const BOT_ID = 'repair-bot'
const OTHER_BOT_ID = 'review-bot'

export const HOME_ACTOR = { kind: 'bot', botId: BOT_ID, chatId: HOME } as const
export const SIBLING_ACTOR = { kind: 'bot', botId: BOT_ID, chatId: SIBLING } as const
export const THREAD_ACTOR = { kind: 'bot', botId: BOT_ID, chatId: THREAD } as const
export const GONE_ACTOR = { kind: 'bot', botId: BOT_ID, chatId: GONE } as const
export const OTHER_BOT_ACTOR = { kind: 'bot', botId: OTHER_BOT_ID, chatId: OTHER_BOT_CHAT } as const
export const OWNER_ACTOR = { kind: 'owner' } as const

let cleanup: (() => Promise<void>) | null = null

/** Closes the rig's stores and removes its directory: for each test's afterEach. */
export async function disposeRig(): Promise<void> {
  const fn = cleanup
  cleanup = null
  setStructuredAgentSessionHost(null)
  await fn?.()
}

export async function createRig() {
  const dir = await mkdtemp(join(tmpdir(), 'orca-item-self-echo-'))
  const itemDbPath = join(dir, 'items.sqlite')
  const orchDbPath = join(dir, 'orchestration.sqlite')

  let items = BotItemsStore.open(itemDbPath)
  let mail = new OrchestrationDb(orchDbPath)
  let journals = createTrackedJournalOpener()

  const bot = {
    id: BOT_ID,
    name: 'Repair Bot',
    folderWorkspaceId: 'bot-home',
    agent: 'codex' as const,
    chatSessionId: HOME
  }
  const otherBot = {
    id: OTHER_BOT_ID,
    name: 'Review Bot',
    folderWorkspaceId: 'other-bot-home',
    agent: 'codex' as const,
    chatSessionId: OTHER_BOT_CHAT
  }

  const chatTitles = new Map<string, string>([
    [HOME, 'Home Chat'],
    [SIBLING, 'Sibling Chat'],
    [THREAD, 'Support Thread'],
    [OTHER_BOT_CHAT, 'Review Home']
  ])

  const buildRecords = () =>
    new Map(
      [HOME, SIBLING, THREAD, THREAD_NEXT, THREAD_TIP, OTHER_BOT_CHAT].map((sessionId) => {
        const workspaceId = folderWorkspaceKey(
          sessionId === OTHER_BOT_CHAT ? otherBot.folderWorkspaceId : bot.folderWorkspaceId
        )
        const title = chatTitles.get(sessionId)
        const record = agentSessionRecordFixture({
          sessionId,
          provider: 'codex',
          ...(title ? { conversationName: title } : {}),
          location: { workspaceId }
        })
        return [sessionId, { record, view: agentSessionConversationView(record) }]
      })
    )

  let rotateContextOnNextEpochRead = false
  // Chats whose tab a person closed: their record stays, and they take no mail.
  const closedTabs = new Set<string>()
  // Chats whose record can't be read now: flagged unreadable, or a read that throws (a locked store).
  const unreadable = new Set<string>()
  const throwing = new Set<string>()
  // Chats a /clear moved on, to the successor named.
  const cleared = new Map<string, string>()

  const mountHost = async () => {
    const records = buildRecords()
    const journalDb = await openTestAgentSessionDatabase(dir)
    const openedJournals = new Map<string, Awaited<ReturnType<typeof journals.open>>>()
    for (const [sessionId, { record }] of records) {
      openedJournals.set(
        sessionId,
        await journals.open({
          identity: {
            sessionId,
            workspaceId: record.location.workspaceId,
            hostId: 'local',
            agent: 'codex',
            providerHandle: codexProviderHandle(`thread-${sessionId}`)
          },
          stateDirectory: dir
        })
      )
    }

    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only record reads and journalDatabase are used by structuredAgentStartJournal and botChatTakingMailNow.
    const hostDeps = {
      journalDatabase: {
        sessionEpoch: async (sessionId: string) => {
          const epoch = await journalDb.sessionEpoch(sessionId)
          if (rotateContextOnNextEpochRead && sessionId === HOME) {
            rotateContextOnNextEpochRead = false
            const entry = records.get(HOME)!
            const updated = agentSessionRecordFixture({
              sessionId: HOME,
              provider: 'codex',
              conversationName: 'Home Chat',
              providerContextBoundary: {
                operationId: 'context-rotated',
                afterFence: 0,
                clearedAt: 1_800_000_000_000
              },
              location: { workspaceId: entry.record.location.workspaceId }
            })
            records.set(HOME, { record: updated, view: agentSessionConversationView(updated) })
          }
          return epoch
        }
      },
      store: {
        getRecord: (id: string) => records.get(id)?.record ?? null,
        listRecords: () => [...records.values()].map((entry) => entry.record),
        getConversation: (id: string) => conversationOf(records, id),
        listConversations: () =>
          [...records.keys()].flatMap((id) => {
            const view = throwing.has(id) ? null : conversationOf(records, id)
            return view ? [view] : []
          }),
        isSessionUnreadable: (id: string) => unreadable.has(id),
        replacedRuntime: () => null,
        isSessionTabRetired: (id: string) => closedTabs.has(id)
      }
    } as unknown as StructuredAgentSessionHostDeps

    const startJournal = structuredAgentStartJournal(
      () => hostDeps,
      async (sessionId) => {
        const journal = openedJournals.get(sessionId)
        if (!journal) {
          throw new Error(`missing journal for ${sessionId}`)
        }
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: appendAgentStart only accesses session.journal for non-bot notes.
        return { journal } as unknown as StructuredAgentSessionHostSession
      }
    )

    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: provides the host store and start-journal ports exercised by sendBotItemMail.
    setStructuredAgentSessionHost({
      deps: hostDeps,
      ...startJournal
    } as unknown as StructuredAgentSessionHost)

    return openedJournals
  }

  /** A chat's record as the host reads it now. An unreadable one still reads as its salvaged view,
   *  as the record store serves it, flagged only by `isSessionUnreadable`. */
  function conversationOf(
    records: Awaited<ReturnType<typeof buildRecords>>,
    id: string
  ): ReturnType<typeof agentSessionConversationView> | null {
    if (throwing.has(id)) {
      throw new Error('agent-session records are locked')
    }
    const entry = records.get(id)
    const next = cleared.get(id)
    if (!entry || !next) {
      return entry?.view ?? null
    }
    return agentSessionConversationView({
      ...entry.record,
      conversationCommand: {
        command: 'clear',
        phase: 'committed',
        state: 'completed',
        callerKey: id,
        operationId: `clear-${id}`,
        replacementSessionId: next
      }
    })
  }

  let openedJournals = await mountHost()
  const wakes: { to: string; type: string }[] = []

  const makeRuntime = (): OrcaRuntimeService =>
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: exercises sendBotItemMail against real item, orchestration, and journal SQLite stores.
    ({
      getOrchestrationDb: () => mail,
      ensureStructuredAgentSessionHost: async () => {},
      publishStructuredAgentSessionTab: async () => {},
      chatTabPersonOf: () => 'owner',
      notifyMessageArrived: (to: string, type: string) => {
        wakes.push({ to, type })
      },
      lookAround: { botOfLook: () => null, botOfTidyUp: () => null },
      bots: { list: () => [bot, otherBot], setHome: async () => bot },
      botItems: {
        openedStore: () => items,
        chatRootOf: (sessionId: string) => createChatOrcaSessionIdResolver()(sessionId),
        chatSource: (
          target: { chatSessionId: string | null },
          chatId: string,
          root: (id: string) => string,
          title: string | null
        ) => {
          if (target.chatSessionId && root(target.chatSessionId) === chatId) {
            return { kind: 'home' as const, title: 'Home Chat' }
          }
          if (chatId === THREAD) {
            return { kind: 'thread' as const, title: 'Support Thread' }
          }
          return { kind: 'chat' as const, title }
        },
        owningChat: ({
          chatId,
          source
        }: {
          chatId: string
          source: { kind: 'home' | 'chat' | 'thread' | 'automation'; title: string | null }
        }) => ({
          id: chatId,
          kind: source.kind,
          title: chatTitles.get(chatId) ?? source.title
        }),
        views: async (records: { uid: string }[]) =>
          records.map((record) => ({
            uid: record.uid,
            links: items
              .links(record.uid)
              .map((link) => ({ kind: link.kind, ref: link.ref, pr: null }))
          }))
      }
    }) as unknown as OrcaRuntimeService

  let runtime = makeRuntime()

  const readNotes = async (sessionId: string): Promise<AgentJournalBotItemNoteItem[]> => {
    const journal = openedJournals.get(sessionId)!
    const rendered: AgentJournalRenderItem[] = []
    await journal.reads.visitItems({ kinds: ['bot-item-note'] }, (_id, _seq, _body, _attr, item) =>
      rendered.push(item)
    )
    return rendered.flatMap((item) => (item.body.kind === 'bot-item-note' ? [item.body] : []))
  }

  const restart = async () => {
    setStructuredAgentSessionHost(null)
    await journals.closeAll()
    items.dispose()
    mail.close()

    items = BotItemsStore.open(itemDbPath)
    mail = new OrchestrationDb(orchDbPath)
    journals = createTrackedJournalOpener()
    openedJournals = await mountHost()
    runtime = makeRuntime()
  }

  cleanup = async () => {
    setStructuredAgentSessionHost(null)
    await journals.closeAll()
    items.dispose()
    mail.close()
    await rm(dir, { recursive: true, force: true })
  }

  return {
    dir,
    closeTab: (sessionId: string) => {
      closedTabs.add(sessionId)
    },
    unreadable,
    throwing,
    cleared,
    /** No chat host for a while, as before one is installed; returns the undo. */
    hideHost: () => {
      const host = getStructuredAgentSessionHost()
      setStructuredAgentSessionHost(null)
      return () => setStructuredAgentSessionHost(host)
    },
    get items() {
      return items
    },
    get mail() {
      return mail
    },
    get runtime() {
      return runtime
    },
    wakes,
    readNotes,
    restart,
    rotateContextOnce: () => {
      rotateContextOnNextEpochRead = true
    }
  }
}

export type Rig = Awaited<ReturnType<typeof createRig>>
