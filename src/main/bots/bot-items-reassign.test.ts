import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { agentSessionConversationView } from '../../shared/agent-session/lifecycle/leases/agent-session-conversation-view'
import { folderWorkspaceKey } from '../../shared/workspace/identity/workspace-scope'
import { setStructuredAgentSessionHost } from '../native-chat/agent-session-wire/host/structured-agent-session-registry'
import type { StructuredAgentSessionHost } from '../native-chat/agent-session-wire/host/structured-agent-session-host'
import { agentSessionRecordFixture } from '../native-chat/testing/agent-session-record-test-fixture'
import { OrchestrationDb } from '../runtime/orchestration/db/orchestration-db'
import type { TopoRuntimeService } from '../runtime/topo-runtime'
import { botItemMailId, sendBotItemMail } from '../runtime/rpc/methods/bots-items-mail'
import { BOT_ITEMS_METHODS } from '../runtime/rpc/methods/bots-items'
import { botItemEventsForClient } from '../runtime/rpc/methods/bots-items-waiting-compat'
import { BOTS_ITEM_REASSIGN_CAPABILITY } from '../../shared/bot-runtime-capabilities'
import { remoteRuntimeClientCapabilities } from '../../shared/remote-runtime/remote-runtime-client-capabilities'
import { BotItemsStore } from './bot-items-store'
import { botItemChangeMail } from './bot-items-mail-text'

const BOT_A = {
  id: 'bot-a',
  name: 'Builder Bot',
  folderWorkspaceId: 'ws-a',
  agent: 'codex' as const,
  paused: false,
  chatSessionId: '11111111-1111-4111-8111-111111111111',
  chatAgent: 'codex' as const
}
const BOT_B = {
  id: 'bot-b',
  name: 'Release Bot',
  folderWorkspaceId: 'ws-b',
  agent: 'codex' as const,
  paused: false,
  chatSessionId: '22222222-2222-4222-8222-222222222222',
  chatAgent: 'codex' as const
}
const SIDE_B = '33333333-3333-4333-8333-333333333333'

const ACTOR_A = { kind: 'bot', botId: BOT_A.id, chatId: BOT_A.chatSessionId } as const
const ACTOR_B = { kind: 'bot', botId: BOT_B.id, chatId: BOT_B.chatSessionId } as const
const OWNER = { kind: 'owner' } as const

describe('bot item reassignment', () => {
  const dirs: string[] = []
  const closers: (() => void)[] = []
  afterEach(() => {
    setStructuredAgentSessionHost(null)
    closers.splice(0).forEach((close) => close())
    dirs.splice(0).forEach((dir) => rmSync(dir, { recursive: true, force: true }))
  })

  function openStore(): { store: BotItemsStore; dir: string } {
    const dir = mkdtempSync(join(tmpdir(), 'topo-item-reassign-'))
    dirs.push(dir)
    const store = BotItemsStore.open(join(dir, 'bot-items.sqlite'))
    closers.push(() => store.dispose())
    return { store, dir }
  }

  function openOrchDb(dir: string, name: string): OrchestrationDb {
    const db = new OrchestrationDb(join(dir, name))
    closers.push(() => db.close())
    return db
  }

  function seedItem(store: BotItemsStore): string {
    const { uid } = store.add(
      {
        ownerBotId: BOT_A.id,
        chatId: BOT_A.chatSessionId,
        source: { kind: 'home', title: 'Home Chat' },
        title: 'Investigate flaky CI check',
        description: 'Fails intermittently on Linux.',
        doneMeans: 'Green across 3 runs.',
        status: 'working',
        links: [
          { kind: 'pr', ref: 'brandonhsz/Topoductor#12345' },
          { kind: 'dispatch', ref: 'ctx_worker_1' },
          { kind: 'file', ref: 'report.md' }
        ]
      },
      ACTOR_A,
      1_000
    )
    store.comment(uid, 'Captured trace logs.', ACTOR_A, [], 2_000)
    return uid
  }

  it("keeps an owner-assigned item in its bot's Activity mark facts, and drops it from the old bot's once moved", () => {
    const { store } = openStore()
    const uid = seedItem(store)
    store.set(uid, { status: 'needs_you', comment: 'Which branch?' }, ACTOR_A, 2_500)

    // Assigned to the owner, the item is still the bot's Needs you row, so its marks must not be pruned.
    store.reassign(uid, { kind: 'owner' }, OWNER, {}, 3_000)
    expect(store.get(uid)).toMatchObject({ ownerBotId: BOT_A.id, assigneeKind: 'owner' })
    expect(store.needsYou([BOT_A.id, BOT_B.id], 3_000).counts).toEqual({ [BOT_A.id]: 1 })
    expect(store.markFacts(BOT_A.id, [uid])).toEqual([
      expect.objectContaining({ uid, status: 'needs_you' })
    ])

    // Moved to another bot, it is no longer the first bot's item: its old marks are left to prune.
    store.reassign(
      uid,
      {
        kind: 'bot',
        botId: BOT_B.id,
        name: BOT_B.name,
        chatId: BOT_B.chatSessionId,
        source: { kind: 'home', title: 'Home Chat' }
      },
      OWNER,
      {},
      4_000
    )
    expect(store.markFacts(BOT_A.id, [uid])).toEqual([])
    expect(store.needsYou([BOT_A.id, BOT_B.id], 4_000).counts).toEqual({ [BOT_B.id]: 1 })
    expect(store.markFacts(BOT_B.id, [uid])).toEqual([
      expect.objectContaining({ uid, status: 'needs_you' })
    ])
  })

  it('reassigns between bots preserving links, comments, status and routing future mail to the new bot', () => {
    const { store } = openStore()
    const uid = seedItem(store)

    const outcome = store.reassign(
      uid,
      {
        kind: 'bot',
        botId: BOT_B.id,
        name: BOT_B.name,
        chatId: BOT_B.chatSessionId,
        source: { kind: 'home', title: 'Home Chat' }
      },
      OWNER,
      {
        note: 'Release team owns this check.',
        fromBotId: BOT_A.id,
        fromBotName: BOT_A.name,
        fromBotFolder: '/bots/a'
      },
      3_000
    )

    expect(outcome.eventId).not.toBeNull()
    expect(outcome.previousOwnerBotId).toBe(BOT_A.id)

    const updated = store.get(uid)!
    expect(updated.ownerBotId).toBe(BOT_B.id)
    expect(updated.chatId).toBe(BOT_B.chatSessionId)
    expect(updated.assigneeKind).toBeNull()
    expect(updated.status).toBe('working')
    expect(updated.description).toBe('Fails intermittently on Linux.')
    expect(updated.doneMeans).toBe('Green across 3 runs.')
    expect(store.links(uid).map((l) => `${l.kind}:${l.ref}`)).toEqual([
      `file:${resolve('/bots/a', 'report.md')}`,
      'pr:brandonhsz/Topoductor#12345',
      'dispatch:ctx_worker_1'
    ])

    const events = store.events(uid, 0, 20)
    expect(events.map((e) => e.kind)).toEqual(['made', 'commented', 'reassigned'])
    expect(events.at(-1)?.data).toEqual({
      from: { kind: 'bot', botId: BOT_A.id, name: BOT_A.name },
      to: { kind: 'bot', botId: BOT_B.id, name: BOT_B.name },
      note: 'Release team owns this check.'
    })

    // Wake mail goes to the new bot with clear handoff context.
    const { mails } = store.owedMail(0)
    expect(mails).toHaveLength(1)
    expect(mails[0]!.ownerBotId).toBe(BOT_B.id)
    expect(mails[0]!.chatId).toBe(BOT_B.chatSessionId)
    const wakeText = botItemChangeMail(mails[0]!.changes)
    expect(wakeText?.subject).toContain('reassigned it to you')
    expect(wakeText?.body).toContain('Release team owns this check.')
    expect(wakeText?.body).toContain('topo bot item show 1')
    store.markMailSent(mails[0]!.changes.map(({ event }) => event.id))

    // Old bot can no longer mutate the item; new bot can.
    expect(() => store.set(uid, { title: 'Nope' }, ACTOR_A)).toThrow(/belongs to another bot/)
    expect(
      store.comment(uid, 'Picked up by Release Bot.', ACTOR_B, [], 4_000).eventId
    ).not.toBeNull()

    // Subsequent owner comments route to the new bot, not the old bot.
    store.ownerComment(uid, 'Please prioritize today.', OWNER, [], 5_000)
    const followUp = store.owedMail(0).mails
    expect(followUp).toHaveLength(1)
    expect(followUp[0]!.ownerBotId).toBe(BOT_B.id)
    expect(followUp[0]!.chatId).toBe(BOT_B.chatSessionId)
  })

  it('records owner as assignee without waking any bot and wakes the bot when reassigned back', () => {
    const { store } = openStore()
    const uid = seedItem(store)

    const toOwner = store.reassign(
      uid,
      { kind: 'owner' },
      ACTOR_A,
      { fromBotName: BOT_A.name },
      3_000
    )
    expect(toOwner.eventId).not.toBeNull()
    expect(store.get(uid)?.ownerBotId).toBe(BOT_A.id)
    expect(store.get(uid)?.assigneeKind).toBe('owner')
    // No wake mail owed when assigned to owner.
    expect(store.owedMail(0).mails).toEqual([])

    // No-op when already assigned to owner.
    expect(store.reassign(uid, { kind: 'owner' }, OWNER, {}, 3_500).unchanged).toBe(true)

    // Owner comments on an owner-assigned item carry an explicit owner-assigned note.
    store.ownerComment(uid, 'Self-note for later.', OWNER, [], 3_600)
    const [ownerNoteMail] = store.owedMail(0).mails
    expect(botItemChangeMail(ownerNoteMail!.changes)?.body).toContain(
      'currently assigned to your owner'
    )
    store.markMailSent(ownerNoteMail!.changes.map(({ event }) => event.id))

    // Reassigning from owner back to the bot wakes it (and omits redundant "from your owner").
    const toBot = store.reassign(
      uid,
      {
        kind: 'bot',
        botId: BOT_A.id,
        name: BOT_A.name,
        chatId: BOT_A.chatSessionId,
        source: { kind: 'home', title: 'Home Chat' }
      },
      OWNER,
      { note: 'Your turn again.' },
      4_000
    )
    expect(toBot.eventId).not.toBeNull()
    expect(store.get(uid)?.assigneeKind).toBeNull()
    const mails = store.owedMail(0).mails
    expect(mails).toHaveLength(1)
    expect(mails[0]!.ownerBotId).toBe(BOT_A.id)
    const backBody = botItemChangeMail(mails[0]!.changes)?.body ?? ''
    expect(backBody).toContain('Your turn again.')
    expect(backBody).not.toContain('from your owner')

    // Reassigning back to owner before the bot handoff mail drains cancels that owed wake mail.
    store.reassign(uid, { kind: 'owner' }, OWNER, { fromBotName: BOT_A.name }, 4_500)
    expect(store.owedMail(0).mails).toEqual([])

    // Reassigning again before an earlier bot-to-bot handoff drains cancels the superseded wake.
    store.reassign(
      uid,
      {
        kind: 'bot',
        botId: BOT_A.id,
        name: BOT_A.name,
        chatId: BOT_A.chatSessionId,
        source: { kind: 'home', title: 'Home Chat' }
      },
      OWNER,
      { note: 'Superseded note for A' },
      4_600
    )
    store.reassign(
      uid,
      {
        kind: 'bot',
        botId: BOT_B.id,
        name: BOT_B.name,
        chatId: BOT_B.chatSessionId,
        source: { kind: 'home', title: 'Home Chat' }
      },
      OWNER,
      { note: 'Final handoff to B', fromBotName: BOT_A.name },
      4_700
    )
    const latestMails = store.owedMail(0).mails
    expect(latestMails).toHaveLength(1)
    expect(latestMails[0]!.ownerBotId).toBe(BOT_B.id)
    expect(latestMails[0]!.changes).toHaveLength(1)
    expect(botItemChangeMail(latestMails[0]!.changes)?.body).toContain('Final handoff to B')
    expect(botItemChangeMail(latestMails[0]!.changes)?.body).not.toContain('Superseded note for A')
    store.markMailSent(latestMails[0]!.changes.map(({ event }) => event.id))

    // Closed items cannot be reassigned until reopened.
    store.close(uid, 'done', 'Shipped', ACTOR_B, undefined, 5_000)
    expect(() => store.reassign(uid, { kind: 'owner' }, OWNER)).toThrow(
      /reopen it before reassigning/
    )
  })

  it('delivers reassignment wake and future owner comments to the new bot Home Chat when its chat is gone', async () => {
    const { store, dir } = openStore()
    const uid = seedItem(store)
    const orchDb = openOrchDb(dir, 'orchestration.sqlite')
    const woke: string[] = []

    // Mount only BOT_B's Home Chat (SIDE_B is deleted/gone to verify Home Chat fallback).
    const homeRecord = agentSessionRecordFixture({
      sessionId: BOT_B.chatSessionId,
      provider: 'codex',
      conversationName: 'Home Chat',
      location: { workspaceId: folderWorkspaceKey(BOT_B.folderWorkspaceId) }
    })
    const records = new Map([
      [BOT_B.chatSessionId, { record: homeRecord, view: agentSessionConversationView(homeRecord) }]
    ])
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: minimal host surface for botChatTakingMail/botHomeMailSession.
    setStructuredAgentSessionHost({
      deps: {
        store: {
          getRecord: (id: string) => records.get(id)?.record ?? null,
          getConversation: (id: string) => records.get(id)?.view ?? null,
          listConversations: () => [...records.values()].map((entry) => entry.view),
          isSessionTabVisible: () => true
        }
      }
    } as unknown as StructuredAgentSessionHost)

    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: minimal runtime surface for sendBotItemMail.
    const runtime = {
      ensureStructuredAgentSessionHost: async () => {},
      getOrchestrationDb: () => orchDb,
      getExistingOrchestrationDb: () => orchDb,
      bots: { list: () => [BOT_A, BOT_B] },
      lookAround: { botOfLook: () => null, botOfTidyUp: () => null },
      notifyMessageArrived: (to: string) => woke.push(to),
      botItems: {
        openedStore: () => store,
        chatRootOf: (id: string) => id,
        chatSource: () => ({ kind: 'home' as const, title: 'Home Chat' }),
        owningChat: ({ chatId }: { chatId: string }) => ({
          id: chatId,
          kind: 'home' as const,
          title: 'Home Chat',
          ...(records.has(chatId) ? {} : { gone: true as const })
        }),
        views: async () => []
      }
    } as unknown as TopoRuntimeService

    store.reassign(
      uid,
      {
        kind: 'bot',
        botId: BOT_B.id,
        name: BOT_B.name,
        chatId: SIDE_B,
        source: { kind: 'chat', title: 'Deleted side chat' }
      },
      OWNER,
      { fromBotName: BOT_A.name },
      3_000
    )

    const [wakeMail] = store.owedMail(0).mails
    expect(await sendBotItemMail(runtime, wakeMail!)).toBe(true)
    store.markMailSent(wakeMail!.changes.map(({ event }) => event.id))

    const stored = orchDb.getMessageById(botItemMailId(wakeMail!.id))
    expect(stored?.to_handle).toBe(`topo_session_id:${BOT_B.chatSessionId}`)
    expect(woke).toEqual([`topo_session_id:${BOT_B.chatSessionId}`])

    // Subsequent owner comment also falls back to BOT_B's Home Chat, never BOT_A.
    store.ownerComment(uid, 'Checking in on the fix.', OWNER, [], 4_000)
    const [commentMail] = store.owedMail(0).mails
    expect(await sendBotItemMail(runtime, commentMail!)).toBe(true)
    store.markMailSent(commentMail!.changes.map(({ event }) => event.id))
    expect(woke).toEqual([
      `topo_session_id:${BOT_B.chatSessionId}`,
      `topo_session_id:${BOT_B.chatSessionId}`
    ])

    // Same-bot chat handoff wakes the destination chat (not suppressed as a sibling-chat self-echo).
    const sideChat2 = 'chat-b-side-2'
    const sameBotTarget = agentSessionRecordFixture({
      sessionId: sideChat2,
      provider: 'codex',
      conversationName: 'Release Side Chat 2',
      location: { workspaceId: folderWorkspaceKey(BOT_B.folderWorkspaceId) }
    })
    records.set(sideChat2, {
      record: sameBotTarget,
      view: agentSessionConversationView(sameBotTarget)
    })
    store.reassign(
      uid,
      {
        kind: 'bot',
        botId: BOT_B.id,
        name: BOT_B.name,
        chatId: sideChat2,
        source: { kind: 'chat', title: 'Release Side Chat 2' }
      },
      ACTOR_B,
      { note: 'Handing to side chat', fromBotName: BOT_B.name },
      5_000
    )
    const [handoffMail] = store.owedMail(0).mails
    expect(await sendBotItemMail(runtime, handoffMail!)).toBe(true)
    expect(woke).toEqual([
      `topo_session_id:${BOT_B.chatSessionId}`,
      `topo_session_id:${BOT_B.chatSessionId}`,
      `topo_session_id:${sideChat2}`
    ])
  })

  it('refuses ephemeral worker handles on bots.items.reassign and gates reassigned events by client capability', async () => {
    const { store, dir } = openStore()
    const orchDb = openOrchDb(dir, 'orch-rpc.sqlite')
    const uid = seedItem(store)
    const reassignMethod = BOT_ITEMS_METHODS.find((m) => m.name === 'bots.items.reassign')!
    const ownerReassign = BOT_ITEMS_METHODS.find((m) => m.name === 'bots.items.owner.reassign')!

    const changed = vi.fn()
    const sendOwedMail = vi.fn(async () => {})
    const homeRecordA = agentSessionRecordFixture({
      sessionId: BOT_A.chatSessionId,
      provider: 'codex',
      conversationName: 'Home Chat',
      location: { workspaceId: folderWorkspaceKey(BOT_A.folderWorkspaceId) }
    })
    const homeRecordB = agentSessionRecordFixture({
      sessionId: BOT_B.chatSessionId,
      provider: 'codex',
      conversationName: 'Home Chat',
      location: { workspaceId: folderWorkspaceKey(BOT_B.folderWorkspaceId) }
    })
    const allRecords = new Map([
      [
        BOT_A.chatSessionId,
        { record: homeRecordA, view: agentSessionConversationView(homeRecordA) }
      ],
      [
        BOT_B.chatSessionId,
        { record: homeRecordB, view: agentSessionConversationView(homeRecordB) }
      ]
    ])
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: minimal host surface for itemsWriter and botHomeMailSession.
    setStructuredAgentSessionHost({
      deps: {
        store: {
          getRecord: (id: string) => allRecords.get(id)?.record ?? null,
          getConversation: (id: string) => allRecords.get(id)?.view ?? null,
          listConversations: () => [...allRecords.values()].map((entry) => entry.view),
          isSessionTabVisible: () => true
        }
      }
    } as unknown as StructuredAgentSessionHost)

    const fakeRuntime = {
      ensureStructuredAgentSessionHost: async () => {},
      bots: { enabled: () => true, assertEnabled: () => {}, list: () => [BOT_A, BOT_B] },
      lookAround: { botOfLook: () => null, botOfTidyUp: () => null },
      getOrchestrationDb: () => orchDb,
      getExistingOrchestrationDb: () => orchDb,
      botItems: {
        store: () => store,
        changed,
        sendOwedMail,
        chatRootOf: (id: string) => id,
        chatTitleOf: () => 'Home Chat',
        chatSource: () => ({ kind: 'home' as const, title: 'Home Chat' }),
        views: async (items: ReturnType<BotItemsStore['get']>[]) =>
          items.map((item) => ({
            uid: item!.uid,
            number: item!.number,
            owner: {
              botId: item!.ownerBotId,
              name: item!.ownerBotId === BOT_A.id ? BOT_A.name : BOT_B.name
            },
            assignee:
              item!.assigneeKind === 'owner'
                ? ({ kind: 'owner' } as const)
                : ({
                    kind: 'bot',
                    botId: item!.ownerBotId,
                    name: item!.ownerBotId === BOT_A.id ? BOT_A.name : BOT_B.name
                  } as const),
            title: item!.title,
            description: item!.description,
            doneMeans: item!.doneMeans,
            status: item!.status,
            chat: { id: item!.chatId, kind: 'home' as const, title: 'Home Chat' },
            madeBy: null,
            question: null,
            closeNote: null,
            wait: null,
            links: [],
            version: item!.version,
            lastEventId: `e${item!.lastEventId}`,
            othersLastEventId: 'e1',
            snoozedUntil: null,
            lastActivityAt: item!.lastActivityAt,
            createdAt: item!.createdAt,
            updatedAt: item!.updatedAt,
            closedAt: null
          }))
      }
    }

    // Ephemeral worker sessions in the target bot's home are also rejected via --chat.
    const workerSessionId = '33333333-3333-4333-8333-333333333333'
    const workerRecord = agentSessionRecordFixture({
      sessionId: workerSessionId,
      provider: 'codex',
      conversationName: 'Worker Run',
      location: { workspaceId: folderWorkspaceKey(BOT_B.folderWorkspaceId) }
    })
    allRecords.set(workerSessionId, {
      record: workerRecord,
      view: agentSessionConversationView(workerRecord)
    })
    vi.spyOn(orchDb, 'hasRecordedStructuredWorkerSession').mockImplementation(
      (session) => session === workerSessionId
    )
    await expect(
      reassignMethod.handler(
        {
          item: '1',
          to: `bot:${BOT_B.id}`,
          chat: workerSessionId,
          callerSessionId: BOT_A.chatSessionId
        },
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: minimal RPC context for unit test.
        {
          runtime: fakeRuntime,
          orchestrationCaller: {
            kind: 'session',
            sessionId: BOT_A.chatSessionId,
            address: `topo_session_id:${BOT_A.chatSessionId}`
          }
        } as never
      )
    ).rejects.toThrow(/ephemeral worker/i)

    await expect(
      reassignMethod.handler(
        { item: '1', to: 'dispatch:ctx_worker_1', callerSessionId: BOT_A.chatSessionId },
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: minimal RPC context for unit test.
        {
          runtime: fakeRuntime,
          orchestrationCaller: {
            kind: 'session',
            sessionId: BOT_A.chatSessionId,
            address: `topo_session_id:${BOT_A.chatSessionId}`
          }
        } as never
      )
    ).rejects.toThrow(/never an ephemeral worker/)

    // Owner reassign to owner does not trigger sendOwedMail.
    changed.mockClear()
    const res = await ownerReassign.handler(
      { item: uid, assignee: { kind: 'owner' } },
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: minimal owner RPC context for unit test.
      { runtime: fakeRuntime, caller: { kind: 'desktop' } } as never
    )
    expect(res.item.assignee).toEqual({ kind: 'owner' })
    expect(sendOwedMail).not.toHaveBeenCalled()
    expect(changed).toHaveBeenCalledTimes(1)

    // Unchanged owner reassign publishes no change notification and sends no mail.
    changed.mockClear()
    const noop = await ownerReassign.handler(
      { item: uid, assignee: { kind: 'owner' } },
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: minimal owner RPC context for unit test.
      { runtime: fakeRuntime, caller: { kind: 'desktop' } } as never
    )
    expect('unchanged' in noop && noop.unchanged).toBe(true)
    expect(changed).not.toHaveBeenCalled()
    expect(sendOwedMail).not.toHaveBeenCalled()

    // Concurrent source-owner mismatch returns retryOwnerBotId without mutating.
    const mismatch = store.reassign(
      uid,
      { kind: 'bot', botId: BOT_B.id, name: BOT_B.name },
      OWNER,
      { fromBotId: 'stale-owner' },
      6_000
    )
    expect(mismatch.retryOwnerBotId).toBe(BOT_A.id)
    expect(mismatch.eventId).toBeNull()
    expect(store.get(uid)!.assigneeKind).toBe('owner')

    // Owner reassign from BOT_A to BOT_B notifies BOTH bots and triggers wake mail.
    const moved = await ownerReassign.handler(
      { item: uid, assignee: { kind: 'bot', botId: BOT_B.id }, note: 'Handing to Release Bot' },
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: minimal owner RPC context for unit test.
      { runtime: fakeRuntime, caller: { kind: 'desktop' } } as never
    )
    expect(moved.item.owner.botId).toBe(BOT_B.id)
    expect(moved.item.assignee).toEqual({ kind: 'bot', botId: BOT_B.id, name: BOT_B.name })
    expect(sendOwedMail).toHaveBeenCalledTimes(1)
    expect(changed).toHaveBeenLastCalledWith(
      expect.arrayContaining([
        expect.objectContaining({ uid, ownerBotId: BOT_A.id }),
        expect.objectContaining({ uid, ownerBotId: BOT_B.id })
      ])
    )

    // Older paired clients and mobile omit reassigned events; local desktop and paired desktop/CLI keep them.
    const sampleEvents = [
      { id: 'e1', kind: 'made' as const, actor: ACTOR_A, data: {}, at: 1 },
      { id: 'e2', kind: 'reassigned' as const, actor: OWNER, data: {}, at: 2 }
    ]
    expect(remoteRuntimeClientCapabilities()).toContain(BOTS_ITEM_REASSIGN_CAPABILITY)
    expect(
      botItemEventsForClient(sampleEvents, { clientKind: 'runtime', clientCapabilities: [] }).map(
        (e) => e.kind
      )
    ).toEqual(['made'])
    expect(
      botItemEventsForClient(sampleEvents, {
        clientKind: 'mobile',
        clientCapabilities: remoteRuntimeClientCapabilities()
      }).map((e) => e.kind)
    ).toEqual(['made'])
    expect(
      botItemEventsForClient(sampleEvents, {
        clientKind: 'runtime',
        caller: { kind: 'desktop' },
        clientCapabilities: []
      }).map((e) => e.kind)
    ).toEqual(['made', 'reassigned'])
    expect(
      botItemEventsForClient(sampleEvents, {
        clientKind: 'runtime',
        clientCapabilities: remoteRuntimeClientCapabilities()
      }).map((e) => e.kind)
    ).toEqual(['made', 'reassigned'])
  })
})
