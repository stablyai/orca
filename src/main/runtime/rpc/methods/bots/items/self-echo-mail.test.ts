import { BOT_WORK_CHOICE_DEFAULTS } from '#shared/bots/settings/bot-work-choices'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { agentSessionConversationView } from '../../../../../../shared/agent-session/lifecycle/leases/agent-session-conversation-view'
import { codexProviderHandle } from '../../../../../../shared/agent-session/lifecycle/provider-handles/agent-session-provider-handle-encoding'
import type { AgentJournalRenderItem } from '../../../../../../shared/agent-session/journal/agent-session-journal-types'
import type { AgentJournalBotItemNoteItem } from '../../../../../../shared/bots/items/bot-item-note'
import {
  botMemorySourceLabel,
  botMemorySourcesOf
} from '../../../../../../shared/bots/turns/bot-memory-source'
import { folderWorkspaceKey } from '../../../../../../shared/workspace/identity/workspace-scope'
import { BOT_ITEM_WAITING_CHECK_BACK_MS } from '../../../../../bots/items/bot-item-waiting-check-back'
import { sendOwedBotItemMailOnce } from '../../../../../bots/items/bot-item-owed-mail'
import { BotItemsStore } from '../../../../../bots/items/bot-items-store'
import { createTrackedJournalOpener } from '../../../../../native-chat/agent-session-journal/store-lifecycle/journal-host-database-test-support'
import { structuredAgentStartJournal } from '../../../../../native-chat/agent-session-wire/acquisition/structured-agent-start-journal'
import type { StructuredAgentSessionHost } from '../../../../../native-chat/agent-session-wire/host/structured-agent-session-host'
import type {
  StructuredAgentSessionHostDeps,
  StructuredAgentSessionHostSession
} from '../../../../../native-chat/agent-session-wire/host/structured-agent-session-host-types'
import { setStructuredAgentSessionHost } from '../../../../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import { agentSessionRecordFixture } from '../../../../../native-chat/testing/agent-session-record-test-fixture'
import { openTestAgentSessionDatabase } from '../../../../agent-session/records/agent-session-record-store-test-harness'
import { OrchestrationDb } from '../../../../orchestration/db/orchestration-db'
import { structuredMailBatchMessage } from '../../../../orchestration/mailbox/structured-mail/structured-mail-batch'
import { structuredMailMessage } from '../../../../orchestration/mailbox/structured-mail/structured-mail-source'
import type { OrcaRuntimeService } from '../../../../orca-runtime'
import { botItemMailId, sendBotItemMail } from './items-mail'

const HOME = '54889ba4-947c-4531-8221-8ab6aea262a9'
const SIBLING = 'eae99fff-0cb1-49a9-877d-b90ceb29375a'
const THREAD = '2b86d615-52cf-490c-9514-563960ec11d0'
const OTHER_BOT_CHAT = '9745ea23-ea63-43d8-9a38-7ac457e021b7'

const BOT_ID = 'repair-bot'
const OTHER_BOT_ID = 'review-bot'

const HOME_ACTOR = { kind: 'bot', botId: BOT_ID, chatId: HOME } as const
const SIBLING_ACTOR = { kind: 'bot', botId: BOT_ID, chatId: SIBLING } as const
const OWNER_ACTOR = { kind: 'owner' } as const

let cleanup: (() => Promise<void>) | null = null

afterEach(async () => {
  vi.useRealTimers()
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

  const deletedChats = new Set<string>()
  const buildRecords = () =>
    new Map(
      [HOME, SIBLING, THREAD, OTHER_BOT_CHAT].flatMap((sessionId) => {
        if (deletedChats.has(sessionId)) {
          return []
        }
        const workspaceId = folderWorkspaceKey(
          sessionId === OTHER_BOT_CHAT ? otherBot.folderWorkspaceId : bot.folderWorkspaceId
        )
        const title = chatTitles.get(sessionId)
        const record = agentSessionRecordFixture({
          sessionId,
          ...(title ? { conversationName: title } : {}),
          location: { workspaceId }
        })
        return [[sessionId, { record, view: agentSessionConversationView(record) }] as const]
      })
    )

  let rotateContextOnNextEpochRead = false
  // What each chat's async-question Skip saved.
  const skippedThrough = new Map<string, string>()
  let skipFails = false
  /** The bot's unread mail as each hold on an answered chat's workers ended. */
  const mailAtRelease: number[] = []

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
        getConversation: (id: string) => records.get(id)?.view ?? null,
        listConversations: () => [...records.values()].map((entry) => entry.view),
        replacedRuntime: () => null,
        isSessionTabRetired: () => false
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
      ...startJournal,
      mutations: {
        skipAsyncQuestions: async (sessionId: string, itemId: string) => {
          if (skipFails) {
            throw new Error('chat unavailable')
          }
          skippedThrough.set(sessionId, itemId)
        }
      }
    } as unknown as StructuredAgentSessionHost)

    return openedJournals
  }

  let openedJournals = await mountHost()
  const wakes: { to: string; type: string }[] = []

  const makeRuntime = (): OrcaRuntimeService =>
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: exercises sendBotItemMail against real item, orchestration, and journal SQLite stores.
    ({
      parts: {
        bots: {
          holdQuestionSession: () => () => {
            mailAtRelease.push(
              [HOME, SIBLING].flatMap((id) => mail.inbox.getUnreadMessages(`orca_session_id:${id}`))
                .length
            )
          },
          lookAround: { botOfLook: () => null, botOfTidyUp: () => null },
          botItems: {
            openedStore: () => items,
            chatRootOf: (sessionId: string) => sessionId,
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
          },
          records: {
            list: () => [bot, otherBot],
            workChoices: () => BOT_WORK_CHOICE_DEFAULTS,
            shareRoles: { accessOf: () => 'member' }
          }
        },
        orchestration: { getOrchestrationDb: () => mail, getExistingOrchestrationDb: () => mail },
        chatHost: { ensureStructuredAgentSessionHost: async () => {} },
        mail: {
          notifyMessageArrived: (to: string, type: string) => void wakes.push({ to, type })
        }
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
    skippedThrough,
    mailAtRelease,
    deletedChats,
    failSkips: () => {
      skipFails = true
    },
    readNotes,
    restart,
    rotateContextOnce: () => {
      rotateContextOnNextEpochRead = true
    }
  }
}

describe('sendBotItemMail same-bot sibling-chat self-echoes', () => {
  it('clears the outside-source memory tag only for item mail wholly from the owner', async () => {
    const rig = await createRig()
    const { uid } = rig.items.add(
      {
        ownerBotId: BOT_ID,
        chatId: HOME,
        source: { kind: 'home', title: 'Home Chat' },
        title: 'Confirm deployment plan',
        status: 'working',
        links: []
      },
      HOME_ACTOR,
      1_000
    )
    const context = {
      db: rig.mail,
      mailboxHandle: `orca_session_id:${HOME}`,
      dispatchId: null,
      cliCommand: 'orca' as const,
      senderSnapshot: () => ({ name: 'Items', agent: null })
    }
    const deliverLatest = async () => {
      const owed = rig.items.owedMail(0).mails.at(-1)!
      expect(await sendBotItemMail(rig.runtime, owed)).toBe(true)
      rig.items.markMailSent(owed.changes.map(({ event }) => event.id))
      const sent = rig.mail.inbox.getMessageById(botItemMailId(owed.id))!
      const { body } = structuredMailMessage({ ...context, message: sent, followUp: undefined })
      return { sent, label: botMemorySourceLabel([botMemorySourcesOf([body])]) }
    }

    const teammate = { kind: 'owner', person: { accountId: 'acct-alice', name: 'Alice' } } as const
    rig.items.ownerComment(uid, 'Hold until Alice reviews.', teammate, [], 2_000)
    const fromTeammate = await deliverLatest()
    expect(fromTeammate.label).toBe('another agent')

    rig.items.ownerComment(uid, 'Ship from phone.', { kind: 'owner', device: 'phone-1' }, [], 3_000)
    const fromOwner = await deliverLatest()
    expect(fromOwner.label).toBeNull()

    const mixed = structuredMailBatchMessage({
      ...context,
      members: [
        { message: fromOwner.sent, followUp: undefined },
        { message: fromTeammate.sent, followUp: undefined }
      ]
    })
    expect(mixed).not.toBeNull()
    expect(botMemorySourceLabel([botMemorySourcesOf([mixed!])])).toBe('another agent')

    rig.items.set(uid, { status: 'waiting', note: 'upstream review' }, HOME_ACTOR, 4_000)
    rig.items.waitingCheckBacks(4_000 + BOT_ITEM_WAITING_CHECK_BACK_MS, [BOT_ID], [])
    expect((await deliverLatest()).label).toBe('another agent')
  })

  async function queueReviews(titles: string[]) {
    const rig = await createRig()
    for (const [index, title] of titles.entries()) {
      const { uid } = rig.items.add(
        {
          ownerBotId: BOT_ID,
          chatId: HOME,
          source: { kind: 'home', title: null },
          title,
          status: 'working',
          links: []
        },
        HOME_ACTOR
      )
      rig.items.set(
        uid,
        { status: 'needs_you', comment: 'Proceed?' },
        HOME_ACTOR,
        100 + index * 86400000
      )
    }
    rig.items.waitingCheckBacks(432000100, [BOT_ID], [], { [BOT_ID]: 3 })
    return rig
  }

  it('keeps the original review receipt when a transfer splits a batch before acknowledgement', async () => {
    const rig = await queueReviews(['Release', 'Review'])
    const batch = rig.items.owedMail(0).mails[0]
    await sendBotItemMail(rig.runtime, batch)
    await rig.restart()
    rig.items.reassign(
      batch.changes[0].item.uid,
      { kind: 'bot', botId: BOT_ID, name: 'Repair Bot', chatId: SIBLING },
      OWNER_ACTOR
    )
    for (const mail of rig.items.owedMail(0).mails) {
      await sendBotItemMail(rig.runtime, mail)
    }
    expect(deliveredItems(rig).map((numbers) => numbers.toSorted())).toEqual([[1, 2]])
    const reviewIds = new Set(batch.changes.map(({ event }) => `e${event.id}`))
    const siblingReviews = rig.mail.inbox
      .getAllMessages(`orca_session_id:${SIBLING}`)
      .flatMap((row) =>
        JSON.parse(row.payload!).botItems.filter((item: { eventId: string }) =>
          reviewIds.has(item.eventId)
        )
      )
    expect(siblingReviews).toEqual([])
  })

  it('finds the receipt even when deleting the new owner cleared the lead review before replay', async () => {
    const rig = await queueReviews(['Release', 'Review'])
    const batch = rig.items.owedMail(0).mails[0]
    await sendBotItemMail(rig.runtime, batch)
    rig.items.reassign(
      batch.changes[0].item.uid,
      { kind: 'bot', botId: OTHER_BOT_ID, name: 'Review Bot', chatId: OTHER_BOT_CHAT },
      OWNER_ACTOR
    )
    rig.items.forgetBot(OTHER_BOT_ID)
    await rig.restart()
    for (const mail of rig.items.owedMail(0).mails) {
      await sendBotItemMail(rig.runtime, mail)
    }
    expect(deliveredItems(rig).map((numbers) => numbers.toSorted())).toEqual([[1, 2]])
  })

  it('recovers the younger question when a longer review window split the batch before a crash', async () => {
    const rig = await queueReviews(['Release', 'Review'])
    vi.useFakeTimers({ toFake: ['Date'], now: 432000101 })
    await sendBotItemMail(rig.runtime, rig.items.owedMail(0).mails[0])
    await rig.restart()
    vi.setSystemTime(518400101)
    await sendBotItemMail(rig.runtime, rig.items.owedMail(0).mails[0])
    expect(deliveredItems(rig)).toEqual([[2], [1]])
  })

  it('delivers the missing review after a crash between inbox insert and outbox acknowledgement', async () => {
    const rig = await queueReviews(['Answered', 'Release', 'Review'])
    const original = rig.items.owedMail(0).mails[0]
    const [answered, active, later] = original.changes.toSorted(
      (a, b) => a.item.number - b.item.number
    )
    rig.items.set(
      answered.item.uid,
      { status: 'working', comment: 'Already decided.' },
      HOME_ACTOR,
      432000101
    )
    vi.useFakeTimers({ toFake: ['Date'], now: 691200101 })
    const until = 800000000
    const snooze = (item: typeof later.item, end: number | null) =>
      rig.items.ownerSnooze(
        { items: [{ uid: item.uid, othersLastEventId: item.lastEventId }], until: end },
        OWNER_ACTOR
      )
    snooze(later.item, until)
    await sendBotItemMail(rig.runtime, original)
    await rig.restart()
    snooze(later.item, null)
    snooze(active.item, until)
    const retry = rig.items.owedMail(0).mails[0]
    await sendBotItemMail(rig.runtime, retry)
    await rig.restart()
    snooze(active.item, null)
    await sendOwedBotItemMailOnce(
      rig.runtime.parts.bots.botItems.openedStore()!,
      (mail) => sendBotItemMail(rig.runtime, mail),
      (error) => {
        throw error
      }
    )
    expect(rig.items.owedMail(0).mails).toEqual([])
    expect(deliveredItems(rig)).toEqual([[3], [2]])
  })

  function deliveredItems(rig: Awaited<ReturnType<typeof createRig>>) {
    return rig.mail.inbox
      .getAllMessages(`orca_session_id:${HOME}`)
      .map((row) =>
        JSON.parse(row.payload!).botItems.map((item: { number: number }) => item.number)
      )
  }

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
    expect(rig.mail.inbox.getMessageById(botItemMailId(owed!.id))).toBeUndefined()

    // Simulate crash before markMailSent: restart reopens SQLite stores with mail still 'owed'.
    await rig.restart()
    const [replayed] = rig.items.owedMail(0).mails
    expect(replayed?.id).toBe(owed!.id)
    expect(await sendBotItemMail(rig.runtime, replayed!)).toBe(true)
    rig.items.markMailSent(replayed!.changes.map(({ event }) => event.id))

    expect(await rig.readNotes(HOME)).toHaveLength(1)
    expect(rig.wakes).toEqual([])
    expect(rig.mail.inbox.getMessageById(botItemMailId(owed!.id))).toBeUndefined()

    // Restart after markMailSent: nothing remains owed.
    await rig.restart()
    expect(rig.items.owedMail(0).mails).toEqual([])
    expect(await rig.readNotes(HOME)).toHaveLength(1)
  })
})

describe("sendBotItemMail for the owner's answer to another chat's question", () => {
  function askFrom(rig: Awaited<ReturnType<typeof createRig>>, actor: typeof SIBLING_ACTOR) {
    const { uid } = rig.items.add(
      {
        ownerBotId: BOT_ID,
        chatId: HOME,
        source: { kind: 'home', title: 'Home Chat' },
        title: 'Handed-over task',
        status: 'working',
        links: []
      },
      HOME_ACTOR
    )
    rig.items.set(
      uid,
      { status: 'needs_you', ask: { questions: [{ prompt: 'Ship it?', options: [] }] } },
      actor
    )
    rig.items.markMailSent(
      rig.items.owedMail(0).mails.flatMap(({ changes }) => changes.map(({ event }) => event.id))
    )
    return uid
  }

  async function deliver(rig: Awaited<ReturnType<typeof createRig>>) {
    rig.wakes.length = 0
    const { mails } = rig.items.owedMail(0)
    for (const owed of mails) {
      expect(await sendBotItemMail(rig.runtime, owed)).toBe(true)
    }
    return mails
  }

  const woken = (sessionId: string) => [{ to: `orca_session_id:${sessionId}`, type: 'status' }]

  it('wakes only the chat that asked, and a resend after a crash reaches no other chat', async () => {
    const rig = await createRig()
    const uid = askFrom(rig, SIBLING_ACTOR)
    rig.items.ownerComment(uid, 'Yes', OWNER_ACTOR)

    const [owed] = await deliver(rig)
    expect(rig.wakes).toEqual(woken(SIBLING))
    const sent = rig.mail.inbox.getMessageById(botItemMailId(owed!.id))!
    expect(sent.to_handle).toBe(`orca_session_id:${SIBLING}`)
    expect(sent.body).toContain('answered your question')

    rig.deletedChats.add(SIBLING)
    await rig.restart()
    await deliver(rig)
    expect(rig.wakes).toEqual([])
  })

  it('quotes the question to the item chat when the chat that asked is gone', async () => {
    const rig = await createRig()
    const uid = askFrom(rig, SIBLING_ACTOR)
    rig.items.ownerComment(uid, 'Yes', OWNER_ACTOR)
    rig.deletedChats.add(SIBLING)
    await rig.restart()

    const [owed] = await deliver(rig)
    const sent = rig.mail.inbox.getMessageById(botItemMailId(owed!.id))!
    expect(sent.to_handle).toBe(`orca_session_id:${HOME}`)
    expect(sent.body).toContain('The question:\n<<<\nShip it?\n>>>\nThe answer:\n<<<\nYes\n>>>')
  })
})

describe('sendBotItemMail settles the chat questions an owner answer names', () => {
  async function answeredAsk(rig: Awaited<ReturnType<typeof createRig>>) {
    const { uid } = rig.items.add(
      {
        ownerBotId: BOT_ID,
        chatId: HOME,
        source: { kind: 'home', title: 'Home Chat' },
        title: 'Daily research',
        status: 'working',
        links: []
      },
      HOME_ACTOR,
      1_000
    )
    rig.items.set(
      uid,
      {
        status: 'needs_you',
        ask: { questions: [{ prompt: 'Signed in yet?', options: [] }] },
        chatQuestion: { sessionId: HOME, itemId: 'question-row' }
      },
      HOME_ACTOR,
      2_000
    )
    // A sibling chat's newer ask replaces it; the owner answers that one.
    rig.items.set(
      uid,
      { status: 'needs_you', ask: { questions: [{ prompt: 'Retry later?', options: [] }] } },
      SIBLING_ACTOR,
      3_000
    )
    rig.items.ownerComment(uid, 'Retry later', OWNER_ACTOR)
    const owed = rig.items.owedMail(0).mails.at(-1)
    expect(owed).toBeDefined()
    return owed!
  }

  it('settles before the mail lands, so a send retried after a failed insert settles again and mails once', async () => {
    const rig = await createRig()
    const owed = await answeredAsk(rig)
    const insert = rig.mail.messages.insertMessage.bind(rig.mail.messages)
    let failInsert = true
    rig.mail.messages.insertMessage = (message) => {
      if (failInsert) {
        failInsert = false
        throw new Error('disk full')
      }
      return insert(message)
    }

    await expect(sendBotItemMail(rig.runtime, owed)).rejects.toThrow('disk full')
    expect(rig.skippedThrough.get(HOME)).toBe('question-row')
    expect(rig.mail.inbox.getMessageById(botItemMailId(owed.id))).toBeFalsy()

    rig.skippedThrough.clear()
    expect(await sendBotItemMail(rig.runtime, owed)).toBe(true)
    expect(rig.skippedThrough.get(HOME)).toBe('question-row')
    expect(rig.mail.inbox.getMessageById(botItemMailId(owed.id))).toBeTruthy()
    // A failed send ends its hold, as its retry has no deadline; the retry holds until its mail is in.
    expect(rig.mailAtRelease).toEqual([0, 1])
  })
})
