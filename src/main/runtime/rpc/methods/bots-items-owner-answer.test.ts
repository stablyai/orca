import { afterEach, describe, expect, it } from 'vitest'
import { agentSessionConversationView } from '../../../../shared/agent-session/lifecycle/leases/agent-session-conversation-view'
import { botItemEventId, type BotItem } from '../../../../shared/bots/bot-items'
import { botItemPickedReplies, botItemQuestionShape } from '../../../../shared/bots/bot-item-ask'
import {
  botItemAnswer,
  botItemWordsBesideAnswers
} from '../../../../shared/bots/bot-item-answer-lines'
import { folderWorkspaceKey } from '../../../../shared/workspace/identity/workspace-scope'
import { sendOwedBotItemMailOnce } from '../../../bots/bot-item-owed-mail'
import type { BotItemsRemote } from '../../../bots/bot-items-ops'
import { BotItemsStore } from '../../../bots/bot-items-store'
import { makeTestBot } from '../../../bots/bot.test-fixture'
import { setStructuredAgentSessionHost } from '../../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import type { StructuredAgentSessionHost } from '../../../native-chat/agent-session-wire/host/structured-agent-session-host'
import { agentSessionRecordFixture } from '../../../native-chat/testing/agent-session-record-test-fixture'
import { OrchestrationDb } from '../../orchestration/db/orchestration-db'
import type { OrcaRuntimeService } from '../../orca-runtime'
import { DESKTOP_RPC_CALLER, LOCAL_CLI_RPC_CALLER } from '../callers/rpc-caller-identity'
import { OWNER_RPC_CALLER_SCOPE, type RpcCallerScope } from '../callers/rpc-caller-scope'
import { RpcDispatcher } from '../dispatcher'
import { BOT_ITEMS_OWNER_METHODS } from './bots-items-owner-methods'
import { botItemMailId, sendBotItemMail } from './bots-items-mail'

const CHAT_ID = 'eae99fff-0cb1-49a9-877d-b90ceb29375a'
const BOT = makeTestBot({
  id: 'bot-ops',
  name: 'OpsBot',
  folderWorkspaceId: 'ops-home',
  chatSessionId: CHAT_ID
})
const OTHER_BOT = makeTestBot({ id: 'bot-other', name: 'OtherBot' })
const AGENT = { kind: 'bot', botId: BOT.id, chatId: CHAT_ID } as const

type Harness = {
  items: BotItemsStore
  mail: OrchestrationDb
  dispatcher: RpcDispatcher
  notified: string[]
  changedUids: string[]
  createNeedsYouItem: (
    ask?: Parameters<BotItemsStore['set']>[1]['ask'],
    comment?: string
  ) => { uid: string; number: number; questionEventId: string }
  call: (
    params: unknown,
    options?: Parameters<RpcDispatcher['dispatch']>[1]
  ) => ReturnType<RpcDispatcher['dispatch']>
  dispose: () => void
}

const harnesses: Harness[] = []
afterEach(() => {
  setStructuredAgentSessionHost(null)
  harnesses.splice(0).forEach((h) => h.dispose())
})

function createHarness(options?: {
  failMailAttempts?: number
  onResolveItem?: () => Promise<void> | void
}): Harness {
  const items = BotItemsStore.open(':memory:')
  const mail = new OrchestrationDb(':memory:')
  const notified: string[] = []
  const changedUids: string[] = []
  let remainingMailFailures = options?.failMailAttempts ?? 0
  const wrappedStore = options?.onResolveItem
    ? new Proxy(items, {
        get(target, prop, receiver) {
          const value: unknown = Reflect.get(target, prop, receiver)
          if ((prop === 'get' || prop === 'byNumber') && typeof value === 'function') {
            return async (...args: unknown[]) => {
              await options.onResolveItem?.()
              return Reflect.apply(value, target, args)
            }
          }
          return typeof value === 'function' ? value.bind(target) : value
        }
      })
    : items
  const chats = new Map([
    [
      CHAT_ID,
      agentSessionConversationView(
        agentSessionRecordFixture({
          sessionId: CHAT_ID,
          location: { workspaceId: folderWorkspaceKey(BOT.folderWorkspaceId) }
        })
      )
    ]
  ])
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only the read-side chat lookup is used by sendBotItemMail and session resolution.
  const chatRecord = agentSessionRecordFixture({
    sessionId: CHAT_ID,
    location: { workspaceId: folderWorkspaceKey(BOT.folderWorkspaceId) }
  })
  setStructuredAgentSessionHost({
    deps: {
      store: {
        getConversation: (id: string) => chats.get(id) ?? null,
        listConversations: () => [...chats.values()],
        requireWritableRecord: (id: string) => {
          if (id !== CHAT_ID) {
            throw new Error(`missing session ${id}`)
          }
          return chatRecord
        },
        isSessionTabRetired: () => false
      }
    }
  } as unknown as StructuredAgentSessionHost)

  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: tests bots.items.owner.answer against real BotItemsStore, OrchestrationDb, and sendBotItemMail.
  const runtime = {
    getRuntimeId: () => 'rt-owner-answer-test',
    getOrchestrationDb: () => mail,
    ensureStructuredAgentSessionHost: async () => {},
    publishStructuredAgentSessionTab: async () => {},
    chatTabPersonOf: () => 'owner',
    notifyMessageArrived: (to: string) => {
      notified.push(to)
    },
    lookAround: { botOfLook: () => null, botOfTidyUp: () => null },
    bots: {
      list: () => [BOT, OTHER_BOT],
      assertEnabled: () => {}
    },
    botItems: {
      store: () => wrappedStore,
      openedStore: () => wrappedStore,
      views: async (records: readonly ReturnType<BotItemsStore['get']>[]) =>
        records.filter(Boolean).map((record) => ({
          uid: record!.uid,
          number: record!.number,
          owner: { botId: record!.ownerBotId, name: BOT.name },
          title: record!.title,
          description: record!.description,
          doneMeans: record!.doneMeans,
          status: record!.status,
          chat: { id: record!.chatId, kind: 'home', title: null },
          madeBy: null,
          question: null,
          closeNote: record!.closeNote,
          wait: null,
          links: [],
          version: record!.version,
          lastEventId: botItemEventId(record!.lastEventId),
          othersLastEventId: botItemEventId(record!.lastEventId),
          snoozedUntil: record!.snoozedUntil,
          lastActivityAt: record!.lastActivityAt,
          createdAt: record!.createdAt,
          updatedAt: record!.updatedAt,
          closedAt: record!.closedAt
        })),
      changed: (records: readonly { uid: string }[]) => {
        changedUids.push(...records.map((entry) => entry.uid))
      },
      sendOwedMail: async () => {
        await sendOwedBotItemMailOnce(
          // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: sendOwedBotItemMailOnce only calls owedMail and markMailSent on the store.
          {
            owedMail: async (after: number) => items.owedMail(after),
            markMailSent: async (ids: readonly number[]) => {
              items.markMailSent(ids)
            }
          } as unknown as BotItemsRemote,
          async (owed) => {
            if (remainingMailFailures > 0) {
              remainingMailFailures -= 1
              throw new Error('simulated transient mail failure')
            }
            return sendBotItemMail(runtime, owed)
          },
          () => {}
        )
      }
    }
  } as unknown as OrcaRuntimeService

  const dispatcher = new RpcDispatcher({
    runtime,
    methods: BOT_ITEMS_OWNER_METHODS
  })

  const harness: Harness = {
    items,
    mail,
    dispatcher,
    notified,
    changedUids,
    createNeedsYouItem: (ask, comment) => {
      const { uid } = items.add(
        {
          ownerBotId: BOT.id,
          chatId: CHAT_ID,
          source: { kind: 'home', title: null },
          title: 'Release v2.1',
          status: 'working',
          links: []
        },
        AGENT
      )
      items.set(
        uid,
        {
          status: 'needs_you',
          ...(ask ? { ask } : { comment: comment ?? 'Should I deploy now?' })
        },
        AGENT
      )
      // Clear any pre-existing owed mail from setup.
      const setupMails = items.owedMail(0).mails
      items.markMailSent(setupMails.flatMap((m) => m.changes.map(({ event }) => event.id)))
      const record = items.get(uid)!
      return {
        uid,
        number: record.number,
        questionEventId: botItemEventId(record.questionEvent!)
      }
    },
    call: (params, options) =>
      dispatcher.dispatch(
        { id: 'req-1', authToken: 'tok', method: 'bots.items.owner.answer', params },
        {
          caller: LOCAL_CLI_RPC_CALLER,
          callerScope: OWNER_RPC_CALLER_SCOPE,
          ...options
        }
      ),
    dispose: () => {
      items.dispose()
      mail.close()
    }
  }
  harnesses.push(harness)
  return harness
}

describe('bots.items.owner.answer', () => {
  it('records UI-compatible owner answer events, transitions to working, clears questionEvent, and delivers wake mail', async () => {
    const h = createHarness()
    const created = h.createNeedsYouItem({
      context: 'CI is green and reviewer signed off.',
      questions: [
        {
          prompt: 'Deploy to production now?',
          options: [{ label: 'Deploy now' }, { label: 'Wait until Monday' }],
          recommended: 0
        }
      ]
    })

    const res = await h.call({
      botId: BOT.id,
      item: String(created.number),
      questionEventId: created.questionEventId,
      replies: ['Deploy now'],
      idempotencyKey: 'dec-1'
    })

    expect(res.ok).toBe(true)
    if (!res.ok) {
      return
    }
    const result = res.result as { item: BotItem; eventId: string; replayed: boolean }
    expect(result.replayed).toBe(false)
    expect(result.item.status).toBe('working')
    expect(result.eventId).toMatch(/^e\d+$/)

    const updated = h.items.get(created.uid)!
    expect(updated.status).toBe('working')
    expect(updated.questionEvent).toBeNull()

    const events = h.items.events(created.uid, 0, 20)
    const commentEvent = events.find(
      (entry) => entry.kind === 'commented' && entry.actor.kind === 'owner'
    )
    const statusEvent = events.at(-1)
    expect(commentEvent).toMatchObject({
      actor: { kind: 'owner' },
      data: {
        text: 'Deploy now',
        answers: created.questionEventId,
        requestId: 'dec-1'
      }
    })
    expect(statusEvent).toMatchObject({
      kind: 'status',
      actor: { kind: 'owner' },
      data: { from: 'needs_you', to: 'working', cause: 'answer' }
    })

    // Exact UI parity: botItemPickedReplies recognizes the recorded comment as a quick-reply pick.
    const questionEvent = events.find(
      (entry) => botItemEventId(entry.id) === created.questionEventId
    )!
    const shape = botItemQuestionShape(questionEvent.data)
    expect(botItemPickedReplies(shape, commentEvent!.data)).toEqual([
      [{ label: 'Deploy now', recommended: true }]
    ])

    // Wake mail delivered once to the bot's chat.
    expect(h.notified).toEqual([`orca_session_id:${CHAT_ID}`])
    const delivered = h.mail.getMessageById(botItemMailId(commentEvent!.id))
    expect(delivered).not.toBeNull()
    expect(delivered!.to_handle).toBe(`orca_session_id:${CHAT_ID}`)
    expect(delivered!.body).toContain('Deploy now')
  })

  it('supports combined quick-reply + freeform text, multi-select, multi-question, and prose-only answers', async () => {
    const h = createHarness()

    // 1. Single decision with --reply + --text (ride-along).
    const single = h.createNeedsYouItem({
      questions: [
        {
          prompt: 'Ship today?',
          options: [{ label: 'Yes' }, { label: 'No' }]
        }
      ]
    })
    const singleRes = await h.call({
      botId: BOT.id,
      item: single.uid,
      questionEventId: single.questionEventId,
      replies: ['Yes'],
      text: 'After staging smoke tests pass.'
    })
    expect(singleRes.ok).toBe(true)
    const singleComment = h.items
      .events(single.uid, 0, 20)
      .find((entry) => entry.kind === 'commented' && entry.actor.kind === 'owner')!
    expect(singleComment.data.text).toBe('Yes\nAfter staging smoke tests pass.')

    // 2. Multi-select decision: preserves agent option order.
    const multi = h.createNeedsYouItem({
      questions: [
        {
          prompt: 'Which targets?',
          options: [{ label: 'macOS' }, { label: 'Linux' }, { label: 'Windows' }],
          multi: true
        }
      ]
    })
    const multiRes = await h.call({
      botId: BOT.id,
      item: multi.uid,
      questionEventId: multi.questionEventId,
      replies: ['Windows', 'macOS']
    })
    expect(multiRes.ok).toBe(true)
    const multiComment = h.items
      .events(multi.uid, 0, 20)
      .find((entry) => entry.kind === 'commented' && entry.actor.kind === 'owner')!
    expect(multiComment.data.text).toBe('macOS, Windows')

    // 3. Multi-question ask with ride-along text.
    const several = h.createNeedsYouItem({
      questions: [
        { prompt: 'Deploy staging?', options: [{ label: 'Yes' }, { label: 'No' }] },
        { prompt: 'Which region?', options: [{ label: 'US' }, { label: 'EU' }] }
      ]
    })
    const severalRes = await h.call({
      botId: BOT.id,
      item: several.uid,
      questionEventId: several.questionEventId,
      replies: ['Deploy staging? → Yes', 'EU'],
      text: 'Watch error rates for 10m.'
    })
    expect(severalRes.ok).toBe(true)
    const severalEvents = h.items.events(several.uid, 0, 20)
    const severalQuestion = severalEvents.find(
      (entry) => botItemEventId(entry.id) === several.questionEventId
    )!
    const severalComment = severalEvents.find(
      (entry) => entry.kind === 'commented' && entry.actor.kind === 'owner'
    )!
    const severalShape = botItemQuestionShape(severalQuestion.data)
    expect(
      botItemPickedReplies(severalShape, severalComment.data).map((p) => p.map((o) => o.label))
    ).toEqual([['Yes'], ['EU']])
    expect(
      botItemWordsBesideAnswers(severalShape, String(severalComment.data.text), [true, true])
    ).toBe('Watch error rates for 10m.')

    // 4. Prose-only Needs you question answered with --text.
    const prose = h.createNeedsYouItem(undefined, 'Which API key tier should I use?')
    const proseRes = await h.call({
      botId: BOT.id,
      item: prose.uid,
      questionEventId: prose.questionEventId,
      text: 'Use the standard production tier.'
    })
    expect(proseRes.ok).toBe(true)
    expect(h.items.get(prose.uid)?.status).toBe('working')
  })

  it('refuses stale questionEventId without writing events or mail', async () => {
    const h = createHarness()
    const created = h.createNeedsYouItem({
      questions: [{ prompt: 'First question?', options: [{ label: 'A' }, { label: 'B' }] }]
    })
    const staleEventId = created.questionEventId

    // Bot asks a newer question, replacing the earlier one.
    h.items.set(
      created.uid,
      {
        status: 'needs_you',
        ask: {
          questions: [{ prompt: 'Second question?', options: [{ label: 'X' }, { label: 'Y' }] }]
        }
      },
      AGENT
    )
    const beforeCount = h.items.events(created.uid, 0, 50).length

    const res = await h.call({
      botId: BOT.id,
      item: created.uid,
      questionEventId: staleEventId,
      replies: ['A']
    })

    expect(res.ok).toBe(false)
    if (!res.ok) {
      expect(res.error.code).toBe('item_changed')
    }
    expect(h.items.events(created.uid, 0, 50)).toHaveLength(beforeCount)
    expect(h.items.get(created.uid)?.status).toBe('needs_you')
    expect(h.notified).toEqual([])
  })

  it('refuses non-needs-you items (working, planned, waiting, done, canceled) without mutating anything', async () => {
    const h = createHarness()
    const created = h.createNeedsYouItem({
      questions: [{ prompt: 'Proceed?', options: [{ label: 'Yes' }, { label: 'No' }] }]
    })

    // Move item to working.
    h.items.set(created.uid, { status: 'working' }, AGENT)
    const workingCount = h.items.events(created.uid, 0, 50).length
    const workingRes = await h.call({
      botId: BOT.id,
      item: created.uid,
      questionEventId: created.questionEventId,
      replies: ['Yes']
    })
    expect(workingRes.ok).toBe(false)
    if (!workingRes.ok) {
      expect(workingRes.error.code).toBe('item_changed')
    }
    expect(h.items.events(created.uid, 0, 50)).toHaveLength(workingCount)

    // Move item to done.
    h.items.close(created.uid, 'done', 'Finished', AGENT)
    const doneCount = h.items.events(created.uid, 0, 50).length
    const doneRes = await h.call({
      botId: BOT.id,
      item: created.uid,
      questionEventId: created.questionEventId,
      replies: ['Yes']
    })
    expect(doneRes.ok).toBe(false)
    if (!doneRes.ok) {
      expect(doneRes.error.code).toBe('item_closed')
    }
    expect(h.items.events(created.uid, 0, 50)).toHaveLength(doneCount)
    expect(h.notified).toEqual([])
  })

  it('refuses invalid quick-reply options or mismatched botId without writing anything', async () => {
    const h = createHarness()
    const created = h.createNeedsYouItem({
      questions: [{ prompt: 'Merge?', options: [{ label: 'Yes' }, { label: 'No' }] }]
    })
    const beforeCount = h.items.events(created.uid, 0, 50).length

    const unknownReply = await h.call({
      botId: BOT.id,
      item: created.uid,
      questionEventId: created.questionEventId,
      replies: ['Maybe']
    })
    expect(unknownReply.ok).toBe(false)
    if (!unknownReply.ok) {
      expect(unknownReply.error.code).toBe('invalid_argument')
    }

    const multiOnSingle = await h.call({
      botId: BOT.id,
      item: created.uid,
      questionEventId: created.questionEventId,
      replies: ['Yes', 'No']
    })
    expect(multiOnSingle.ok).toBe(false)
    if (!multiOnSingle.ok) {
      expect(multiOnSingle.error.code).toBe('invalid_argument')
    }

    const wrongBot = await h.call({
      botId: OTHER_BOT.id,
      item: created.uid,
      questionEventId: created.questionEventId,
      replies: ['Yes']
    })
    expect(wrongBot.ok).toBe(false)
    if (!wrongBot.ok) {
      expect(wrongBot.error.code).toBe('not_found')
    }

    expect(h.items.events(created.uid, 0, 50)).toHaveLength(beforeCount)
    expect(h.items.get(created.uid)?.status).toBe('needs_you')
  })

  it('replays idempotently with the same idempotencyKey without duplicate events or mail, and rejects payload mismatch', async () => {
    const h = createHarness()
    const created = h.createNeedsYouItem({
      questions: [{ prompt: 'Ship now?', options: [{ label: 'Yes' }, { label: 'No' }] }]
    })
    const params = {
      botId: BOT.id,
      item: created.uid,
      questionEventId: created.questionEventId,
      replies: ['Yes'],
      idempotencyKey: 'retry-key-42'
    }

    const first = await h.call(params)
    expect(first.ok).toBe(true)
    if (!first.ok) {
      return
    }
    const firstResult = first.result as { eventId: string; replayed: boolean }
    expect(firstResult.replayed).toBe(false)
    const eventCountAfterFirst = h.items.events(created.uid, 0, 50).length
    expect(h.notified).toHaveLength(1)

    // Retry with identical payload after item moved to working: returns recorded answer cleanly.
    const second = await h.call(params)
    expect(second.ok).toBe(true)
    if (!second.ok) {
      return
    }
    expect(second.result).toMatchObject({
      eventId: firstResult.eventId,
      replayed: true
    })
    expect(h.items.events(created.uid, 0, 50)).toHaveLength(eventCountAfterFirst)
    expect(h.notified).toHaveLength(1)

    // Reusing the same idempotencyKey with a different answer is rejected.
    const mismatchedReply = await h.call({
      ...params,
      replies: ['No']
    })
    expect(mismatchedReply.ok).toBe(false)
    if (!mismatchedReply.ok) {
      expect(mismatchedReply.error.code).toBe('request_mismatch')
    }

    // Reusing the same idempotencyKey with a different questionEventId is rejected.
    const mismatchedQuestion = await h.call({
      ...params,
      questionEventId: 'e999'
    })
    expect(mismatchedQuestion.ok).toBe(false)
    if (!mismatchedQuestion.ok) {
      expect(mismatchedQuestion.error.code).toBe('request_mismatch')
    }
  })

  it('enforces caller-scope boundaries: allows owner & paired-owner plain CLI, refuses bot-share, agent sessions, and Orca terminals', async () => {
    const h = createHarness()
    const created = h.createNeedsYouItem({
      questions: [{ prompt: 'Approve?', options: [{ label: 'Yes' }, { label: 'No' }] }]
    })
    const params = {
      botId: BOT.id,
      item: created.uid,
      questionEventId: created.questionEventId,
      replies: ['Yes']
    }

    // 1. Chats-only bot-share teammate is refused at dispatcher admission.
    const shareScope: RpcCallerScope = { kind: 'bot-share', botId: BOT.id, accountId: 'acct-alice' }
    const shareRes = await h.call(params, { callerScope: shareScope, pairedDeviceId: 'dev-alice' })
    expect(shareRes.ok).toBe(false)
    if (!shareRes.ok) {
      expect(shareRes.error.code).toBe('forbidden')
    }

    // 2. Workspace-tier bot-share teammate is also refused at dispatcher admission.
    const workspaceShareScope: RpcCallerScope = { ...shareScope, workspaceTier: true }
    const wsShareRes = await h.call(params, {
      callerScope: workspaceShareScope,
      pairedDeviceId: 'dev-alice'
    })
    expect(wsShareRes.ok).toBe(false)
    if (!wsShareRes.ok) {
      expect(wsShareRes.error.code).toBe('forbidden')
    }

    // 3. Verified agent session caller (resolved from injected agentSessionId) is refused.
    const sessionRes = await h.dispatcher.dispatch(
      {
        id: 'req-session',
        authToken: 'tok',
        method: 'bots.items.owner.answer',
        params,
        orchestrationCompatibilityEvidence: { agentSessionId: CHAT_ID }
      },
      {
        caller: LOCAL_CLI_RPC_CALLER,
        callerScope: OWNER_RPC_CALLER_SCOPE
      }
    )
    expect(sessionRes.ok).toBe(false)
    if (!sessionRes.ok) {
      expect(sessionRes.error.code).toBe('not_owner')
    }

    // 4. Orca terminal evidence is refused.
    const terminalRes = await h.dispatcher.dispatch(
      {
        id: 'req-term',
        authToken: 'tok',
        method: 'bots.items.owner.answer',
        params,
        orchestrationCompatibilityEvidence: { terminalHandle: 'term_abc' }
      },
      { caller: LOCAL_CLI_RPC_CALLER, callerScope: OWNER_RPC_CALLER_SCOPE }
    )
    expect(terminalRes.ok).toBe(false)
    if (!terminalRes.ok) {
      expect(terminalRes.error.code).toBe('not_owner')
    }

    // Nothing was mutated by any of the refused callers.
    expect(h.items.get(created.uid)?.status).toBe('needs_you')
    expect(h.notified).toEqual([])

    // 5. Remote paired owner CLI (no agent/terminal evidence) succeeds.
    const pairedRes = await h.call(params, {
      caller: { kind: 'paired-device', deviceId: 'owner-laptop', agent: true },
      callerScope: { kind: 'runtime-paired', grants: [] },
      pairedDeviceId: 'owner-laptop'
    })
    expect(pairedRes.ok).toBe(true)
    expect(h.items.get(created.uid)?.status).toBe('working')

    // 6. Desktop caller succeeds on a fresh item too.
    const second = h.createNeedsYouItem({
      questions: [{ prompt: 'Continue?', options: [{ label: 'Yes' }] }]
    })
    const desktopRes = await h.call(
      {
        botId: BOT.id,
        item: second.uid,
        questionEventId: second.questionEventId,
        replies: ['Yes']
      },
      { caller: DESKTOP_RPC_CALLER, callerScope: OWNER_RPC_CALLER_SCOPE }
    )
    expect(desktopRes.ok).toBe(true)
  })

  it('matches exact option labels containing arrow syntax before qualified parsing', async () => {
    const h = createHarness()
    const created = h.createNeedsYouItem({
      questions: [
        {
          prompt: 'Choice?',
          options: [{ label: 'Choice? → Yes' }, { label: 'No' }]
        }
      ]
    })

    const res = await h.call({
      botId: BOT.id,
      item: created.uid,
      questionEventId: created.questionEventId,
      replies: ['Choice? → Yes']
    })

    expect(res.ok).toBe(true)
    const events = h.items.events(created.uid, 0, 20)
    const question = events.find((entry) => botItemEventId(entry.id) === created.questionEventId)!
    const comment = events.find(
      (entry) => entry.kind === 'commented' && entry.actor.kind === 'owner'
    )!
    expect(comment.data.text).toBe('Choice? → Yes')
    expect(
      botItemPickedReplies(botItemQuestionShape(question.data), comment.data).map((picks) =>
        picks.map((option) => option.label)
      )
    ).toEqual([['Choice? → Yes']])
  })

  it('resolves repeated question heads across multi-line prompts in reply order', async () => {
    const h = createHarness()
    const created = h.createNeedsYouItem({
      questions: [
        { prompt: 'Deploy?\nStaging', options: [{ label: 'Yes' }, { label: 'No' }] },
        { prompt: 'Deploy?\nProduction', options: [{ label: 'Yes' }, { label: 'No' }] }
      ]
    })

    const res = await h.call({
      botId: BOT.id,
      item: created.uid,
      questionEventId: created.questionEventId,
      replies: ['Deploy? → Yes', 'Deploy? → No']
    })

    expect(res.ok).toBe(true)
    const events = h.items.events(created.uid, 0, 20)
    const question = events.find((entry) => botItemEventId(entry.id) === created.questionEventId)!
    const comment = events.find(
      (entry) => entry.kind === 'commented' && entry.actor.kind === 'owner'
    )!
    expect(comment.data.text).toBe('Deploy? → Yes\nDeploy? → No')
    const shape = botItemQuestionShape(question.data)
    expect(botItemAnswer(shape, 0, comment.data)).toEqual({ words: 'Yes', picked: true })
    expect(botItemAnswer(shape, 1, comment.data)).toEqual({ words: 'No', picked: true })
  })

  it('drains still-owed mail on a matching idempotent retry without duplicating accepted mail', async () => {
    const h = createHarness({ failMailAttempts: 1 })
    const created = h.createNeedsYouItem({
      questions: [{ prompt: 'Ship now?', options: [{ label: 'Yes' }, { label: 'No' }] }]
    })
    const params = {
      botId: BOT.id,
      item: created.uid,
      questionEventId: created.questionEventId,
      replies: ['Yes'],
      idempotencyKey: 'retry-owed-mail'
    }

    const first = await h.call(params)
    expect(first.ok).toBe(true)
    expect(h.changedUids).toEqual([created.uid])
    // Initial mail delivery failed and left the answer mail owed.
    expect(h.notified).toEqual([])
    expect(h.items.owedMail(0).mails).toHaveLength(1)

    // Matching retry replays cleanly without re-notifying changedUids, and drains the owed mail.
    const second = await h.call(params)
    expect(second.ok).toBe(true)
    if (second.ok) {
      expect(second.result).toMatchObject({ replayed: true })
    }
    expect(h.changedUids).toEqual([created.uid])
    expect(h.notified).toEqual([`orca_session_id:${CHAT_ID}`])
    expect(h.items.owedMail(0).mails).toEqual([])

    // Another retry after delivery does not duplicate mail or wake notifications.
    const third = await h.call(params)
    expect(third.ok).toBe(true)
    expect(h.notified).toEqual([`orca_session_id:${CHAT_ID}`])
  })

  it('rechecks plugin approval after async item lookup and aborts before writing', async () => {
    let active = true
    let assertActiveCalls = 0
    let caughtError: unknown
    const h = createHarness({
      onResolveItem: async () => {
        active = false
      }
    })
    const created = h.createNeedsYouItem({
      questions: [{ prompt: 'Approve?', options: [{ label: 'Yes' }, { label: 'No' }] }]
    })
    const beforeCount = h.items.events(created.uid, 0, 50).length

    const res = await h.call(
      {
        botId: BOT.id,
        item: created.uid,
        questionEventId: created.questionEventId,
        replies: ['Yes']
      },
      {
        onHandlerError: (error) => {
          caughtError = error
        },
        plugin: {
          key: 'acme.board',
          name: 'Board',
          assertActive: () => {
            assertActiveCalls += 1
            if (!active) {
              throw Object.assign(new Error('plugin approval revoked'), {
                code: 'consent_required'
              })
            }
          }
        }
      }
    )

    expect(res.ok).toBe(false)
    expect(assertActiveCalls).toBe(1)
    expect(caughtError).toMatchObject({ code: 'consent_required' })
    expect(h.items.get(created.uid)?.status).toBe('needs_you')
    expect(h.items.events(created.uid, 0, 50)).toHaveLength(beforeCount)
    expect(h.notified).toEqual([])
  })
})
