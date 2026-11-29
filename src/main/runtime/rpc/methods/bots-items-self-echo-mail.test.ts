import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { agentSessionConversationView } from '../../../../shared/agent-session/lifecycle/leases/agent-session-conversation-view'
import { codexProviderHandle } from '../../../../shared/agent-session/lifecycle/provider-handles/agent-session-provider-handle-encoding'
import type { AgentJournalRenderItem } from '../../../../shared/agent-session/journal/agent-session-journal-types'
import { BOT_ITEM_MAIL_SENDER } from '../../../../shared/bots/bot-item-mail-sender'
import type { AgentJournalBotItemNoteItem } from '../../../../shared/bots/bot-item-note'
import { botItemEventId } from '../../../../shared/bots/bot-items'
import { folderWorkspaceKey } from '../../../../shared/workspace/identity/workspace-scope'
import { noteBotItemWrite } from '../../../bots/bot-item-chat-notes'
import { BotItemsStore } from '../../../bots/bot-items-store'
import { botItemsStoreFile } from '../../../bots/bot-items-input'
import { BotItemsHost, type BotItemsHostDeps } from '../../../bots/bot-items-runtime'
import type { BotItemsRemote } from '../../../bots/bot-items-ops'
import { BotsDbWorkerClient } from '../../../bots/db-worker/bots-db-worker-client'
import {
  closeBotsDbStores,
  handleBotsDbRequest
} from '../../../bots/db-worker/bots-db-worker-entry'
import { inProcessWorker } from '../../../worker-threads/in-process-worker.test-fixture'
import type { BotItemMail } from '../../../bots/bot-items-schema'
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
import { botItemMailId, sendBotItemMail } from './bots-items-mail'
import { withdrawItemAsk } from './bots-items-withdraw-ask'

// The production drain's store lives in the profile directory: the rig's own temp directory.
const profile = vi.hoisted(() => ({ directory: '' }))
vi.mock('../../../orca-profiles/profile-storage-paths', () => ({
  getProfileUserDataPath: () => profile.directory
}))

const HOME = '54889ba4-947c-4531-8221-8ab6aea262a9'
const SIBLING = 'eae99fff-0cb1-49a9-877d-b90ceb29375a'
const THREAD = '2b86d615-52cf-490c-9514-563960ec11d0'
const OTHER_BOT_CHAT = '9745ea23-ea63-43d8-9a38-7ac457e021b7'
// A chat whose record is gone: its item mail falls back to Home Chat.
const GONE = '0f4b1c9e-2f6a-4d1b-9c55-7a3e5f0d8b21'
// A /clear successor of the thread chat whose record has not loaded.
const THREAD_UNLOADED = 'd3c2b1a0-7e6f-4a5b-9c8d-1e2f3a4b5c6d'
// The thread chat's /clear lineage when it has one: THREAD → THREAD_NEXT → THREAD_TIP.
const THREAD_NEXT = '5a4b3c2d-1e0f-4a9b-8c7d-6e5f4a3b2c1d'
const THREAD_TIP = '8f7e6d5c-4b3a-4c2d-9e1f-0a9b8c7d6e5f'

const BOT_ID = 'repair-bot'
const OTHER_BOT_ID = 'review-bot'

const HOME_ACTOR = { kind: 'bot', botId: BOT_ID, chatId: HOME } as const
const SIBLING_ACTOR = { kind: 'bot', botId: BOT_ID, chatId: SIBLING } as const
const THREAD_ACTOR = { kind: 'bot', botId: BOT_ID, chatId: THREAD } as const
const GONE_ACTOR = { kind: 'bot', botId: BOT_ID, chatId: GONE } as const
const OTHER_BOT_ACTOR = { kind: 'bot', botId: OTHER_BOT_ID, chatId: OTHER_BOT_CHAT } as const
const OWNER_ACTOR = { kind: 'owner' } as const

let cleanup: (() => Promise<void>) | null = null
const workers: (() => void)[] = []

afterEach(async () => {
  for (const dispose of workers.splice(0)) {
    dispose()
  }
  const fn = cleanup
  cleanup = null
  setStructuredAgentSessionHost(null)
  await fn?.()
})

async function createRig() {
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
      notifyMessageArrived: (to: string, type: string) => {
        wakes.push({ to, type })
      },
      lookAround: { botOfLook: () => null, botOfTidyUp: () => null },
      bots: { list: () => [bot, otherBot] },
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

describe('sendBotItemMail same-bot sibling-chat self-echoes', () => {
  it('skips passive notes for non-ask same-bot sibling-chat updates and appends notes for sibling-chat asks without waking', async () => {
    const rig = await createRig()
    const { uid } = rig.items.add(
      {
        ownerBotId: BOT_ID,
        chatId: HOME,
        source: { kind: 'home', title: 'Home Chat' },
        title: 'Investigate flaky check',
        status: 'planned',
        links: []
      },
      HOME_ACTOR
    )

    rig.items.set(
      uid,
      { status: 'working', comment: 'Picked this up in the side chat.' },
      SIBLING_ACTOR
    )

    const [nonAsk] = rig.items.owedMail(0).mails
    expect(nonAsk).toBeDefined()
    expect(await sendBotItemMail(rig.runtime, nonAsk!)).toBe(true)
    rig.items.markMailSent(nonAsk!.changes.map(({ event }) => event.id))

    expect(rig.mail.getMessageById(botItemMailId(nonAsk!.id))).toBeUndefined()
    expect(rig.wakes).toEqual([])
    expect(rig.items.owedMail(0).mails).toEqual([])
    expect(await rig.readNotes(HOME)).toEqual([])

    rig.items.set(
      uid,
      {
        status: 'needs_you',
        ask: {
          questions: [
            {
              prompt: 'Should we retry the check?',
              options: [{ label: 'Yes' }, { label: 'No' }]
            }
          ]
        }
      },
      SIBLING_ACTOR
    )
    const [asked] = rig.items.owedMail(0).mails
    expect(asked).toBeDefined()
    expect(await sendBotItemMail(rig.runtime, asked!)).toBe(true)
    rig.items.markMailSent(asked!.changes.map(({ event }) => event.id))

    expect(rig.mail.getMessageById(botItemMailId(asked!.id))).toBeUndefined()
    expect(rig.wakes).toEqual([])

    const notes = await rig.readNotes(HOME)
    expect(notes).toEqual([
      {
        kind: 'bot-item-note',
        noteId: `m${asked!.id}`,
        by: { kind: 'chat', chatId: SIBLING, title: 'Sibling Chat' },
        entries: [
          expect.objectContaining({
            uid,
            event: 'commented',
            question: expect.objectContaining({ text: 'Should we retry the check?' })
          }),
          expect.objectContaining({
            uid,
            event: 'status',
            from: 'working',
            to: 'needs_you'
          })
        ]
      }
    ])
  })

  it('inserts orca:items mail and wakes immediately for owner answers including askedInConversation', async () => {
    const rig = await createRig()
    const { uid } = rig.items.add(
      {
        ownerBotId: BOT_ID,
        chatId: THREAD,
        source: { kind: 'thread', title: 'Support Thread' },
        title: 'Reply to customer thread',
        status: 'working',
        links: []
      },
      THREAD_ACTOR,
      1_000
    )

    const question = rig.items.set(
      uid,
      {
        status: 'needs_you',
        askedInConversation: THREAD,
        ask: {
          questions: [{ prompt: 'Send the refund?', options: [{ label: 'Yes' }, { label: 'No' }] }]
        }
      },
      THREAD_ACTOR,
      2_000
    )
    const item = rig.items.get(uid)!
    await noteBotItemWrite(
      { events: async (...args) => rig.items.events(...args) },
      THREAD,
      item,
      question.eventId!,
      undefined
    )

    rig.items.ownerComment(uid, 'Yes', OWNER_ACTOR)
    const [owed] = rig.items.owedMail(0).mails
    expect(owed).toBeDefined()

    expect(await sendBotItemMail(rig.runtime, owed!)).toBe(true)

    const sent = rig.mail.getMessageById(botItemMailId(owed!.id))
    expect(sent).toBeDefined()
    expect(sent?.from_handle).toBe(BOT_ITEM_MAIL_SENDER)
    expect(sent?.to_handle).toBe(`orca_session_id:${THREAD}`)
    expect(JSON.parse(sent!.payload!)).toMatchObject({ askedInConversation: THREAD })
    expect(rig.wakes).toEqual([{ to: `orca_session_id:${THREAD}`, type: 'status' }])

    const notes = await rig.readNotes(THREAD)
    expect(notes).toHaveLength(1)
    const questionId = botItemEventId(item.questionEvent!)
    expect(notes[0]?.entries[0]).toMatchObject({
      event: 'commented',
      question: { id: questionId, text: 'Send the refund?' }
    })
  })

  it('inserts orca:items mail and wakes immediately for a mixed batch with same-bot and owner changes', async () => {
    const rig = await createRig()
    const { uid } = rig.items.add(
      {
        ownerBotId: BOT_ID,
        chatId: HOME,
        source: { kind: 'home', title: 'Home Chat' },
        title: 'Prepare release notes',
        status: 'working',
        links: []
      },
      HOME_ACTOR
    )

    rig.items.comment(uid, 'Drafted changelog section.', SIBLING_ACTOR)
    rig.items.ownerComment(uid, 'Include the migration callout too.', OWNER_ACTOR)

    const owedList = rig.items.owedMail(0).mails
    expect(owedList).toHaveLength(2)
    const mixed: BotItemMail = {
      id: owedList[0]!.id,
      ownerBotId: BOT_ID,
      chatId: HOME,
      changes: owedList.flatMap((entry) => entry.changes)
    }

    expect(await sendBotItemMail(rig.runtime, mixed)).toBe(true)

    const sent = rig.mail.getMessageById(botItemMailId(mixed.id))
    expect(sent).toBeDefined()
    expect(sent?.from_handle).toBe(BOT_ITEM_MAIL_SENDER)
    expect(sent?.subject).toContain('Your owner')
    expect(sent?.body).toContain('Drafted changelog section.')
    expect(sent?.body).toContain('Include the migration callout too.')
    expect(rig.wakes).toEqual([{ to: `orca_session_id:${HOME}`, type: 'status' }])

    expect(await rig.readNotes(HOME)).toEqual([])
  })

  it("inserts orca:items mail and wakes immediately for another bot's change without writing a non-ask note", async () => {
    const rig = await createRig()
    const { uid } = rig.items.add(
      {
        ownerBotId: BOT_ID,
        chatId: HOME,
        source: { kind: 'home', title: 'Home Chat' },
        title: 'Audit API latency',
        status: 'working',
        links: []
      },
      HOME_ACTOR
    )

    rig.items.link(uid, [{ kind: 'pr', ref: 'example-org/sample-repo#42' }], OTHER_BOT_ACTOR)
    const [owed] = rig.items.owedMail(0).mails
    expect(owed).toBeDefined()

    expect(await sendBotItemMail(rig.runtime, owed!)).toBe(true)

    const sent = rig.mail.getMessageById(botItemMailId(owed!.id))
    expect(sent).toBeDefined()
    expect(sent?.from_handle).toBe(BOT_ITEM_MAIL_SENDER)
    expect(sent?.subject).toContain('Another agent linked to it')
    expect(rig.wakes).toEqual([{ to: `orca_session_id:${HOME}`, type: 'status' }])

    expect(await rig.readNotes(HOME)).toEqual([])
  })

  it('stays idempotent across retries and host restarts without duplicating passive ask notes', async () => {
    const rig = await createRig()
    const { uid } = rig.items.add(
      {
        ownerBotId: BOT_ID,
        chatId: HOME,
        source: { kind: 'home', title: 'Home Chat' },
        title: 'Clean up stale branches',
        status: 'working',
        links: []
      },
      HOME_ACTOR
    )

    rig.items.set(
      uid,
      {
        status: 'needs_you',
        ask: {
          questions: [
            { prompt: 'Prune stale branches?', options: [{ label: 'Yes' }, { label: 'No' }] }
          ]
        }
      },
      SIBLING_ACTOR
    )
    const [owed] = rig.items.owedMail(0).mails
    expect(owed).toBeDefined()

    // If the recipient chat clears/rotates context mid-capture, leave it owed so the retry writes the note.
    rig.rotateContextOnce()
    expect(await sendBotItemMail(rig.runtime, owed!)).toBe(false)
    expect(await rig.readNotes(HOME)).toHaveLength(0)

    // Retry succeeds + immediate in-process retry before markMailSent commits does not duplicate.
    expect(await sendBotItemMail(rig.runtime, owed!)).toBe(true)
    expect(await sendBotItemMail(rig.runtime, owed!)).toBe(true)
    expect(await rig.readNotes(HOME)).toHaveLength(1)
    expect(rig.wakes).toEqual([])
    expect(rig.mail.getMessageById(botItemMailId(owed!.id))).toBeUndefined()

    // Simulate crash before markMailSent: restart reopens SQLite stores with mail still 'owed'.
    await rig.restart()
    const [replayed] = rig.items.owedMail(0).mails
    expect(replayed?.id).toBe(owed!.id)
    expect(await sendBotItemMail(rig.runtime, replayed!)).toBe(true)
    rig.items.markMailSent(replayed!.changes.map(({ event }) => event.id))

    expect(await rig.readNotes(HOME)).toHaveLength(1)
    expect(rig.wakes).toEqual([])
    expect(rig.mail.getMessageById(botItemMailId(owed!.id))).toBeUndefined()

    // Restart after markMailSent: nothing remains owed.
    await rig.restart()
    expect(rig.items.owedMail(0).mails).toEqual([])
    expect(await rig.readNotes(HOME)).toHaveLength(1)
  })
})

type Rig = Awaited<ReturnType<typeof createRig>>

/** The production drain: the items host's owed-mail pass, on the rig's profile through the bots DB
 *  worker's real client and handler. `beforeRoute` runs once each owed record has committed, as
 *  its mail starts routing. */
function drainOn(rig: Rig, beforeRoute: () => void = () => {}) {
  profile.directory = rig.dir
  const client = new BotsDbWorkerClient(inProcessWorker(handleBotsDbRequest).factory)
  workers.push(() => {
    client.dispose()
    closeBotsDbStores()
  })
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the owed-mail pass reads only the store, the bots and sendMail.
  const host = new BotItemsHost({
    workRuntime: { getOrchestrationDb: () => rig.mail },
    db: client,
    bots: () => rig.runtime.bots.list(),
    githubCache: () => ({ pr: {}, issue: {} }),
    automations: () => [],
    chatTitle: () => null,
    chatExists: () => true,
    chatRoot: (id: string) => id,
    threadChats: () => [],
    automationRunChats: () => [],
    notify: () => {},
    sendMail: async (mail: BotItemMail) => {
      beforeRoute()
      return sendBotItemMail(rig.runtime, mail)
    }
  } as unknown as BotItemsHostDeps)
  return { host, store: host.store(false) }
}

const REASON = 'Antigravity is signed in again.'
const HANDED_OVER =
  "[Orca: This item's chat takes no mail now, so the work it held comes to this chat: pick it back up here.]"

/** An item made in `chatId`, whose chat asks its owner to sign in. */
async function askIn(
  store: BotItemsRemote,
  by: typeof THREAD_ACTOR | typeof GONE_ACTOR | typeof HOME_ACTOR | typeof SIBLING_ACTOR
): Promise<string> {
  const { uid } = await store.add(
    {
      ownerBotId: BOT_ID,
      chatId: by.chatId,
      source: { kind: 'thread', title: 'Support Thread' },
      title: 'Review PR #51618',
      status: 'working',
      links: []
    },
    by
  )
  await store.set(
    uid,
    {
      status: 'needs_you',
      comment: 'agy printed "Please sign in", so the review is held.',
      ask: { questions: [{ prompt: 'Can you sign in to Antigravity?', options: [] }] }
    },
    by
  )
  return uid
}

/** Withdraws the item's open question as the RPC does, from `by`'s chat. */
async function withdraw(
  rig: Rig,
  store: BotItemsRemote,
  uid: string,
  by: typeof HOME_ACTOR | typeof THREAD_ACTOR | typeof SIBLING_ACTOR
): Promise<void> {
  const item = (await store.get(uid))!
  const bot = rig.runtime.bots.list().find((entry) => entry.id === BOT_ID)!
  await withdrawItemAsk(rig.runtime, store, item, item.questionEvent!, REASON, {
    bot,
    actor: by
  })
}

/** The mail database's item mail and the items store's owed mail, read back from disk. */
async function persisted(rig: Rig, id: number) {
  for (const dispose of workers.splice(0)) {
    dispose()
  }
  const items = BotItemsStore.open(botItemsStoreFile(rig.dir))
  try {
    return {
      owed: items.owedMail(0).mails.length,
      mail: rig.mail.getMessageById(botItemMailId(id)) ?? null
    }
  } finally {
    items.dispose()
  }
}

/** The notice woke Home Chat alone, went there with the work handed to it, and nothing stays owed,
 *  read back from disk. */
async function expectHandedToHome(rig: Rig, id: number): Promise<void> {
  expect(rig.wakes).toEqual([{ to: `orca_session_id:${HOME}`, type: 'status' }])
  const { owed, mail } = await persisted(rig, id)
  expect({ owed, to: mail?.to_handle }).toEqual({ owed: 0, to: `orca_session_id:${HOME}` })
  expect(mail?.body).toContain(HANDED_OVER)
}

describe('sendBotItemMail for a withdrawn question', () => {
  it("wakes the item's own chat, and nothing when its chat was known closed when it was withdrawn", async () => {
    const rig = await createRig()
    const { host, store } = drainOn(rig)

    // Its chat is alive: the thread chat wakes to pick the held work back up.
    const live = await askIn(store, THREAD_ACTOR)
    await withdraw(rig, store, live, HOME_ACTOR)
    const [toThread] = (await store.owedMail(0)).mails
    await host.sendOwedMail()
    expect(rig.mail.getMessageById(botItemMailId(toThread!.id))?.to_handle).toBe(
      `orca_session_id:${THREAD}`
    )
    expect(rig.wakes).toEqual([{ to: `orca_session_id:${THREAD}`, type: 'status' }])

    // Its chat's tab was already closed when Home Chat withdrew it, so its mail falls back to Home
    // Chat, the chat that withdrew it: no wake, on the first send and on a replay.
    const orphan = await askIn(store, SIBLING_ACTOR)
    rig.closeTab(SIBLING)
    await withdraw(rig, store, orphan, HOME_ACTOR)
    const withdrawal = (await store.events(orphan, 0, 50)).at(-1)!
    expect(withdrawal.data).toMatchObject({ cause: 'withdrawn', itemChatClosed: true })
    const [toHome] = (await store.owedMail(0)).mails
    expect(await sendBotItemMail(rig.runtime, toHome!)).toBe(true)
    expect(await sendBotItemMail(rig.runtime, toHome!)).toBe(true)
    await host.sendOwedMail()
    expect(await persisted(rig, toHome!.id)).toEqual({ owed: 0, mail: null })
    expect(rig.wakes).toHaveLength(1)
  })

  it("wakes Home Chat when the item's chat closes after the withdrawal, before its mail routes", async () => {
    const rig = await createRig()
    const { host, store } = drainOn(rig, () => rig.closeTab(THREAD))
    const uid = await askIn(store, THREAD_ACTOR)
    await withdraw(rig, store, uid, HOME_ACTOR)
    const [owed] = (await store.owedMail(0)).mails
    expect(owed?.chatId).toBe(THREAD)

    await host.sendOwedMail()

    // The work the closed chat held falls to Home Chat, which the mail wakes.
    expect(rig.wakes).toEqual([{ to: `orca_session_id:${HOME}`, type: 'status' }])
    const { owed: left, mail } = await persisted(rig, owed!.id)
    expect(left).toBe(0)
    expect(mail?.to_handle).toBe(`orca_session_id:${HOME}`)
    expect(mail?.body).toContain('withdrew the question, so it is In progress again')
    expect(mail?.body).toContain(HANDED_OVER)
  })

  it("wakes Home Chat when the item's chat closes before a retry", async () => {
    const rig = await createRig()
    let failed = false
    const { host, store } = drainOn(rig, () => {
      if (!failed) {
        failed = true
        throw new Error('items host not ready')
      }
    })
    const uid = await askIn(store, THREAD_ACTOR)
    await withdraw(rig, store, uid, HOME_ACTOR)
    const [owed] = (await store.owedMail(0)).mails

    // The first pass fails before routing and leaves it owed; the chat closes before the retry.
    await host.sendOwedMail()
    expect((await store.owedMail(0)).mails.map((mail) => mail.id)).toEqual([owed!.id])
    expect(rig.wakes).toEqual([])
    rig.closeTab(THREAD)
    await host.sendOwedMail()

    await expectHandedToHome(rig, owed!.id)
  })

  // Unknown is not closed: each of these at the withdrawal leaves its mail news for Home Chat.
  const UNKNOWN_ITEM_CHATS: {
    state: string
    asker: typeof THREAD_ACTOR | typeof GONE_ACTOR
    /** Makes the item's chat unknown while it is withdrawn; returns what undoes it, if it passes. */
    during: (rig: Rig) => (() => void) | void
  }[] = [
    {
      state: 'flagged unreadable',
      asker: THREAD_ACTOR,
      during: (rig) => void rig.unreadable.add(THREAD)
    },
    { state: 'whose record never loaded', asker: GONE_ACTOR, during: () => {} },
    {
      state: 'whose /clear successor has not loaded',
      asker: THREAD_ACTOR,
      during: (rig) => void rig.cleared.set(THREAD, THREAD_UNLOADED)
    },
    {
      state: 'read while the records are locked',
      asker: THREAD_ACTOR,
      during: (rig) => {
        rig.throwing.add(THREAD)
        return () => rig.throwing.delete(THREAD)
      }
    },
    {
      state: 'withdrawn before the chat host is installed',
      asker: THREAD_ACTOR,
      during: (rig) => rig.hideHost()
    }
  ]

  it.each(UNKNOWN_ITEM_CHATS)(
    'wakes Home Chat with the work for an item chat $state, never treating it as closed',
    async ({ asker, during }) => {
      const rig = await createRig()
      let undo: (() => void) | void
      const { host, store } = drainOn(rig, () => {
        undo?.()
        undo = undefined
        rig.closeTab(THREAD)
      })
      const uid = await askIn(store, asker)
      undo = during(rig)
      await withdraw(rig, store, uid, HOME_ACTOR)

      // The saved withdrawal claims no closed chat.
      const withdrawal = (await store.events(uid, 0, 50)).at(-1)!
      expect(withdrawal.data).toMatchObject({ cause: 'withdrawn' })
      expect(withdrawal.data).not.toHaveProperty('itemChatClosed')
      const [owed] = (await store.owedMail(0)).mails
      expect(owed?.chatId).toBe(asker.chatId)

      await host.sendOwedMail()

      await expectHandedToHome(rig, owed!.id)
    }
  )

  /** THREAD's lineage runs on to THREAD_TIP, whose tab is closed. */
  const closeLineage = (rig: Rig) => {
    rig.cleared.set(THREAD, THREAD_NEXT)
    rig.cleared.set(THREAD_NEXT, THREAD_TIP)
    rig.closeTab(THREAD_TIP)
  }

  it.each([
    { hop: 'root', unreadable: THREAD },
    { hop: 'intermediate', unreadable: THREAD_NEXT },
    { hop: 'tip', unreadable: THREAD_TIP }
  ])(
    'wakes Home Chat with the work when the closed lineage has a salvaged unreadable $hop',
    async ({ unreadable }) => {
      const rig = await createRig()
      const { host, store } = drainOn(rig)
      const uid = await askIn(store, THREAD_ACTOR)
      closeLineage(rig)
      rig.unreadable.add(unreadable)
      await withdraw(rig, store, uid, HOME_ACTOR)

      const withdrawal = (await store.events(uid, 0, 50)).at(-1)!
      expect(withdrawal.data).toMatchObject({ cause: 'withdrawn' })
      expect(withdrawal.data).not.toHaveProperty('itemChatClosed')
      const [owed] = (await store.owedMail(0)).mails

      await host.sendOwedMail()

      await expectHandedToHome(rig, owed!.id)
    }
  )

  // The saved closed flag silences only the chat that withdrew it: here another chat did.
  it('wakes Home Chat when another chat withdrew a question whose chat was confirmed closed', async () => {
    const rig = await createRig()
    const { host, store } = drainOn(rig)
    const uid = await askIn(store, THREAD_ACTOR)
    rig.closeTab(THREAD)
    await withdraw(rig, store, uid, SIBLING_ACTOR)

    const withdrawal = (await store.events(uid, 0, 50)).at(-1)!
    expect(withdrawal.data).toMatchObject({ cause: 'withdrawn', itemChatClosed: true })
    const [owed] = (await store.owedMail(0)).mails

    await host.sendOwedMail()

    await expectHandedToHome(rig, owed!.id)
  })

  it('stays silent when every hop of the closed lineage reads back', async () => {
    const rig = await createRig()
    const { host, store } = drainOn(rig)
    const uid = await askIn(store, THREAD_ACTOR)
    closeLineage(rig)
    await withdraw(rig, store, uid, HOME_ACTOR)

    const withdrawal = (await store.events(uid, 0, 50)).at(-1)!
    expect(withdrawal.data).toMatchObject({ cause: 'withdrawn', itemChatClosed: true })
    const [owed] = (await store.owedMail(0)).mails

    await host.sendOwedMail()

    expect(rig.wakes).toEqual([])
    expect(await persisted(rig, owed!.id)).toEqual({ owed: 0, mail: null })
  })

  it("wakes the item chat's live /clear successor, with no hand-over", async () => {
    const rig = await createRig()
    const { host, store } = drainOn(rig)
    const uid = await askIn(store, THREAD_ACTOR)
    rig.cleared.set(THREAD, THREAD_NEXT)
    await withdraw(rig, store, uid, HOME_ACTOR)

    const withdrawal = (await store.events(uid, 0, 50)).at(-1)!
    expect(withdrawal.data).not.toHaveProperty('itemChatClosed')
    const [owed] = (await store.owedMail(0)).mails

    await host.sendOwedMail()

    expect(rig.wakes).toEqual([{ to: `orca_session_id:${THREAD_NEXT}`, type: 'status' }])
    const { owed: left, mail } = await persisted(rig, owed!.id)
    expect(left).toBe(0)
    expect(mail?.to_handle).toBe(`orca_session_id:${THREAD_NEXT}`)
    expect(mail?.body).toContain('withdrew the question, so it is In progress again')
    expect(mail?.body).not.toContain(HANDED_OVER)
  })

  it('stays silent when a live chat withdraws its own question', async () => {
    const rig = await createRig()
    const { host, store } = drainOn(rig)
    const uid = await askIn(store, THREAD_ACTOR)
    await withdraw(rig, store, uid, THREAD_ACTOR)

    await host.sendOwedMail()

    const item = await store.get(uid)
    expect(item?.status).toBe('working')
    expect(rig.wakes).toEqual([])
    const events = await store.events(uid, 0, 50)
    const withdrawal = events.at(-1)!
    expect(withdrawal.data).toMatchObject({ cause: 'withdrawn' })
    expect(await persisted(rig, withdrawal.id)).toEqual({ owed: 0, mail: null })
  })
})
