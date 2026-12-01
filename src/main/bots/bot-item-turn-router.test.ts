// Item-scoped work turns: real OrchestrationDb + OrchestrationStructuredMailboxPointerDelivery +
// BotItemTurnRouter, proving routing, fallback, ordering, passive Home notes, and restart recovery.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { testOrcaSessionId } from '../../shared/agent-session/identity/orca-session-address-test-fixture'
import { OrchestrationDb } from '../runtime/orchestration/db/orchestration-db'
import '../runtime/orchestration/db/contract-constants'
import '../runtime/orchestration/db/messages/mailbox-routing-page'
import '../runtime/orchestration/db/dispatch-row-writer'
import type { StructuredSendAnswer } from '../native-chat/agent-session-journal/journal-mail-observation'
import type { AgentJournalMessageItem } from '../../shared/agent-session/journal/agent-session-journal-types'
import { BOT_ITEM_MAIL_SENDER } from '../../shared/bots/bot-item-mail-sender'
import type { BotItemTurnReplyNote } from '../../shared/bots/bot-item-turn-note'
import {
  itemTurnHomeNoteBody,
  itemTurnHomeNoteClientMessageId
} from '../../shared/bots/bot-item-turn-note'
import type { StructuredMailboxPointerHost } from '../runtime/orchestration/mailbox/structured-pointer/structured-mailbox-pointer-host-contract'
import { OrchestrationStructuredMailboxPointerDelivery } from '../runtime/orchestration/mailbox/structured-pointer/structured-mailbox-pointer-delivery'
import { StructuredMailboxParking } from '../runtime/orchestration/mailbox/structured-mail/structured-mailbox-parking'
import { BotItemTurnRouter } from './bot-item-turn-router'
import { BotItemTurnStore } from './bot-item-turn-store'

const HOME_SESSION = testOrcaSessionId('00000000-0000-4000-8000-000000000001')
const HOME_MAILBOX = `orca_session_id:${HOME_SESSION}`
const BOT_ID = 'bot_test_1'
const ITEM_UID = 'item_uid_42'
const ITEM_2_UID = 'item_uid_43'

const TEST_BOT = {
  id: BOT_ID,
  name: 'Helper',
  paused: false
}

type SentCard = {
  sessionId: string
  operationId: string
  body: AgentJournalMessageItem
  state: 'accepted' | 'waiting' | 'withdrawn'
}

class FakeChatHost {
  cards = new Map<string, SentCard>()
  sentOrder: { sessionId: string; operationId: string; body: AgentJournalMessageItem }[] = []
  refuseSessions = new Set<string>()
  queueSessions = new Set<string>()
  aliveSessions = new Set<string>([HOME_SESSION])
  wokeSessions: string[] = []
  withdrawnOps: string[] = []

  host(): StructuredMailboxPointerHost {
    return {
      send: async (input) => {
        if (this.refuseSessions.has(input.sessionId)) {
          return { kind: 'refused' }
        }
        if (!this.aliveSessions.has(input.sessionId)) {
          return { kind: 'unattached' }
        }
        if (!input.stillOwed()) {
          return { kind: 'obsolete' }
        }
        const key = `${input.sessionId}:${input.operationId}`
        const queued = this.queueSessions.has(input.sessionId)
        if (!this.cards.has(key)) {
          this.cards.set(key, {
            sessionId: input.sessionId,
            operationId: input.operationId,
            body: input.body,
            state: queued ? 'waiting' : 'accepted'
          })
          this.sentOrder.push({
            sessionId: input.sessionId,
            operationId: input.operationId,
            body: input.body
          })
        }
        input.admitted?.()
        return queued ? { kind: 'queued' } : { kind: 'sent', state: 'accepted' }
      },
      observe: async (sessionId, operationId): Promise<StructuredSendAnswer> => {
        const card = this.cards.get(`${sessionId}:${operationId}`)
        return card ? { kind: card.state } : { kind: 'absent' }
      },
      observeMail: async (attempt) => {
        const card = this.cards.get(`${attempt.session_id}:${attempt.operation_id}`)
        return {
          epoch: 'epoch-1',
          state: card ? { kind: card.state } : { kind: 'absent' },
          body: card?.body ?? null,
          withdrawal: 'unknown'
        }
      },
      wakeQueue: (sessionId) => {
        this.wokeSessions.push(sessionId)
      },
      withdraw: async (sessionId, operationId) => {
        const card = this.cards.get(`${sessionId}:${operationId}`)
        if (card && card.state === 'waiting') {
          card.state = 'withdrawn'
          this.withdrawnOps.push(operationId)
          return { kind: 'withdrawn' }
        }
        return card ? { kind: card.state } : { kind: 'absent' }
      },
      idle: async (sessionId) => !this.queueSessions.has(sessionId),
      currentFence: (sessionId) => (this.aliveSessions.has(sessionId) ? 1 : null),
      watchJournal: () => () => undefined
    }
  }
}

function makeItemCommentMail(db: OrchestrationDb, id: string, itemUid = ITEM_UID, number = 42) {
  db.insertMessage({
    id,
    from: BOT_ITEM_MAIL_SENDER,
    to: HOME_MAILBOX,
    type: 'status',
    subject: `Item #${number} comment`,
    body: 'Owner commented: please check this.',
    payload: JSON.stringify({
      botItems: [{ uid: itemUid, number, eventId: `ev_${id}`, kind: 'commented' }],
      itemOwner: { botId: BOT_ID, name: TEST_BOT.name }
    }),
    orcaAuthored: 'item-mail'
  })
}

function makeWorkerDoneMail(
  db: OrchestrationDb,
  opts: {
    messageId: string
    itemUid?: string | null
  }
): string {
  const run = db.createRun({
    objective: 'test-run',
    coordinatorHandle: null,
    coordinatorPaneKey: null,
    coordinatorOrcaSessionId: HOME_SESSION
  })
  const task = db.createTask({
    runId: run.id,
    spec: 'do work'
  })
  const dispatch = db.createDispatchContext({
    taskId: task.id,
    assigneeHandle: 'worker_1',
    creator: { kind: 'system' },
    maxDepth: Number.MAX_SAFE_INTEGER
  })
  if (opts.itemUid) {
    db.db
      .prepare('UPDATE dispatch_contexts SET origin_ref = ? WHERE id = ?')
      .run(`bot-item:${opts.itemUid}`, dispatch.id)
  }
  db.insertMessage({
    id: opts.messageId,
    runId: run.id,
    from: 'worker_1',
    to: `run:${run.id}`,
    type: 'worker_done',
    subject: 'Worker finished',
    body: 'Completed the requested change.',
    payload: JSON.stringify({ dispatchId: dispatch.id, taskId: task.id, outcome: 'succeeded' })
  })
  return `run:${run.id}`
}

describe('item-scoped work turns', () => {
  let db: OrchestrationDb
  let chatHost: FakeChatHost
  let nextSessionIdx: number
  let publishedNotes: { botId: string; homeSessionId: string; note: BotItemTurnReplyNote }[]
  let releasedSessions: string[]
  let closedSessions: string[]

  beforeEach(() => {
    db = new OrchestrationDb(':memory:')
    chatHost = new FakeChatHost()
    nextSessionIdx = 2
    publishedNotes = []
    releasedSessions = []
    closedSessions = []
  })

  afterEach(() => {
    db.close()
  })

  function createHarness(
    overrides?: Partial<ConstructorParameters<typeof BotItemTurnRouter<typeof TEST_BOT>>[0]>
  ) {
    const items = new Map([
      [ITEM_UID, { uid: ITEM_UID, ownerBotId: BOT_ID, number: 42, title: 'Fix query' }],
      [ITEM_2_UID, { uid: ITEM_2_UID, ownerBotId: BOT_ID, number: 43, title: 'Update UI' }]
    ])
    const router = new BotItemTurnRouter<typeof TEST_BOT>({
      resolveHomeBot: (sessionId) =>
        sessionId === HOME_SESSION ? { bot: TEST_BOT, homeSessionId: HOME_SESSION } : null,
      isGroupMember: () => false,
      isConnectorBound: () => false,
      readItem: async (uid) => items.get(uid) ?? null,
      readSnapshot: async (uid, owe) => `SNAPSHOT:${uid}:owe=${owe}`,
      startItemSession: async () => {
        const id = `00000000-0000-4000-8000-${String(nextSessionIdx++).padStart(12, '0')}`
        chatHost.aliveSessions.add(id)
        return id
      },
      isSessionAlive: (sessionId) => chatHost.aliveSessions.has(sessionId),
      closeUnusedSession: async (sessionId) => {
        closedSessions.push(sessionId)
        chatHost.aliveSessions.delete(sessionId)
      },
      releaseSession: async (sessionId) => {
        releasedSessions.push(sessionId)
      },
      hasPendingWork: async (sessionId) =>
        db.getStructuredMailSendMailboxesForSession(sessionId).length > 0,
      readTurn: async () => ({ reply: 'Fixed the query and verified.', messageIds: [] }),
      publishHomeNote: async (botId, homeSessionId, note) => {
        publishedNotes.push({ botId, homeSessionId, note })
      },
      store: new BotItemTurnStore(() => db),
      noteRetryDelaysMs: [10],
      ...overrides
    })

    const delivery = new OrchestrationStructuredMailboxPointerDelivery({
      getDb: () => db,
      getMessageWaiters: () => undefined,
      resolveStructuredTarget: (handle) =>
        handle === HOME_MAILBOX || handle.startsWith('run:')
          ? { sessionId: HOME_SESSION, dispatchId: null }
          : null,
      routeTarget: router.routeTarget,
      mayRouteTarget: (d, m, s) => router.mayRoute(d, m, s),
      getCliCommand: () => 'orca',
      senderSnapshot: (party) => ({ party, name: party.address, agent: null }),
      host: chatHost.host()
    })

    return { router, delivery }
  }

  it('routes an owner item comment and a worker_done for an item to the item session, not Home', async () => {
    const { delivery } = createHarness()

    makeItemCommentMail(db, 'msg_comment_1', ITEM_UID, 42)
    delivery.deliverForHandle(HOME_MAILBOX)
    await vi.waitFor(() => expect(chatHost.sentOrder).toHaveLength(1))

    const itemSession = chatHost.sentOrder[0]!.sessionId
    expect(itemSession).not.toBe(HOME_SESSION)

    const runMailbox = makeWorkerDoneMail(db, {
      messageId: 'msg_done_1',
      itemUid: ITEM_2_UID
    })
    delivery.deliverForHandle(runMailbox)
    await vi.waitFor(() => expect(chatHost.sentOrder).toHaveLength(2))

    const item2Session = chatHost.sentOrder[1]!.sessionId
    expect(item2Session).not.toBe(HOME_SESSION)
    expect(item2Session).not.toBe(itemSession)
  })

  it('keeps events with no item on Home', async () => {
    const { delivery } = createHarness()

    db.insertMessage({
      id: 'msg_generic_1',
      from: 'agent_other',
      to: HOME_MAILBOX,
      type: 'question',
      subject: 'Hello',
      body: 'General update'
    })
    delivery.deliverForHandle(HOME_MAILBOX)
    await vi.waitFor(() => expect(chatHost.sentOrder).toHaveLength(1))

    const runMailbox = makeWorkerDoneMail(db, {
      messageId: 'msg_done_no_item',
      itemUid: null
    })
    delivery.deliverForHandle(runMailbox)
    await vi.waitFor(() => expect(chatHost.sentOrder).toHaveLength(2))

    expect(chatHost.sentOrder[0]!.sessionId).toBe(HOME_SESSION)
    expect(chatHost.sentOrder[1]!.sessionId).toBe(HOME_SESSION)
  })

  it('falls back to Home with mail delivered once when fresh session creation fails', async () => {
    const { delivery } = createHarness({
      startItemSession: async () => {
        throw new Error('session start failed')
      }
    })

    makeItemCommentMail(db, 'msg_fallback_create', ITEM_UID, 42)
    delivery.deliverForHandle(HOME_MAILBOX)
    await vi.waitFor(() => expect(chatHost.sentOrder).toHaveLength(1))

    expect(chatHost.sentOrder[0]!.sessionId).toBe(HOME_SESSION)
  })

  it('falls back to Home with mail delivered once when the fresh item session refuses admission', async () => {
    const refusedSessionId = '00000000-0000-4000-8000-000000000099'
    chatHost.aliveSessions.add(refusedSessionId)
    chatHost.refuseSessions.add(refusedSessionId)

    const { delivery } = createHarness({
      startItemSession: async () => refusedSessionId
    })

    makeItemCommentMail(db, 'msg_fallback_refuse', ITEM_UID, 42)
    delivery.deliverForHandle(HOME_MAILBOX)
    await vi.waitFor(() => expect(chatHost.sentOrder).toHaveLength(1))

    expect(chatHost.sentOrder[0]!.sessionId).toBe(HOME_SESSION)
    await vi.waitFor(() => expect(closedSessions).toContain(refusedSessionId))
  })

  it('reuses one item session for two events on the same item and admits them in order', async () => {
    const { router, delivery } = createHarness()

    makeItemCommentMail(db, 'msg_order_1', ITEM_UID, 42)
    const runMailbox = makeWorkerDoneMail(db, {
      messageId: 'msg_order_2',
      itemUid: ITEM_UID
    })

    delivery.deliverForHandle(HOME_MAILBOX)
    await vi.waitFor(() => expect(chatHost.sentOrder).toHaveLength(1))
    delivery.deliverForHandle(runMailbox)
    await vi.waitFor(() => expect(chatHost.sentOrder).toHaveLength(2))

    const itemSession = chatHost.sentOrder[0]!.sessionId
    expect(itemSession).not.toBe(HOME_SESSION)
    expect(chatHost.sentOrder[1]!.sessionId).toBe(itemSession)
    expect(router.isItemTurnSession(itemSession)).toBe(true)

    await router.turnEnded(itemSession, 'turn_1', { outcome: 'success' })
    expect(releasedSessions).toHaveLength(0)

    await router.turnEnded(itemSession, 'turn_2', { outcome: 'success' })
    expect(releasedSessions).toEqual([itemSession])
    expect(router.isItemTurnSession(itemSession)).toBe(false)
  })

  it('publishes an owed owner-comment reply in Home as a passive note and keeps routine worker reports quiet', async () => {
    const { router, delivery } = createHarness({
      readTurn: async (_sessionId, turnId) =>
        turnId === 'turn_comment'
          ? { reply: 'I checked the logs and fixed the bug.', messageIds: ['msg_note_1'] }
          : { reply: 'Updated item status quietly.', messageIds: ['msg_routine_1'] }
    })

    makeItemCommentMail(db, 'msg_note_1', ITEM_UID, 42)
    delivery.deliverForHandle(HOME_MAILBOX)
    await vi.waitFor(() => expect(chatHost.sentOrder).toHaveLength(1))
    const commentSession = chatHost.sentOrder[0]!.sessionId
    await router.turnEnded(commentSession, 'turn_comment', { outcome: 'success' })
    await vi.waitFor(() => expect(publishedNotes).toHaveLength(1))

    expect(publishedNotes[0]!.homeSessionId).toBe(HOME_SESSION)
    const note = publishedNotes[0]!.note
    expect(itemTurnHomeNoteClientMessageId(note.deliveryKey)).toBe('bot-item-turn:msg_note_1')
    const body = itemTurnHomeNoteBody(note)
    expect(body.kind).toBe('status')
    expect(body.text).toContain('Item #42 · Fix query')
    expect(body.text).toContain('I checked the logs and fixed the bug.')

    const runMailbox = makeWorkerDoneMail(db, {
      messageId: 'msg_routine_1',
      itemUid: ITEM_2_UID
    })
    delivery.deliverForHandle(runMailbox)
    await vi.waitFor(() => expect(chatHost.sentOrder).toHaveLength(2))
    const workerSession = chatHost.sentOrder[1]!.sessionId
    await router.turnEnded(workerSession, 'turn_routine', { outcome: 'success' })
    expect(publishedNotes).toHaveLength(1)
  })

  it('recovers accepted/waiting mail in its recorded item session after a restart mid-turn', async () => {
    const itemSessionId = '00000000-0000-4000-8000-000000000077'
    chatHost.aliveSessions.add(itemSessionId)
    chatHost.queueSessions.add(itemSessionId)

    const { delivery } = createHarness({
      startItemSession: async () => itemSessionId
    })

    makeItemCommentMail(db, 'msg_restart_1', ITEM_UID, 42)
    delivery.deliverForHandle(HOME_MAILBOX)
    await vi.waitFor(() => expect(chatHost.sentOrder).toHaveLength(1))

    expect(chatHost.sentOrder[0]!.sessionId).toBe(itemSessionId)
    const waitingCard = chatHost.cards.get(
      `${itemSessionId}:${chatHost.sentOrder[0]!.operationId}`
    )!
    expect(waitingCard.state).toBe('waiting')

    const restarted = new OrchestrationStructuredMailboxPointerDelivery({
      getDb: () => db,
      getMessageWaiters: () => undefined,
      resolveStructuredTarget: (handle) =>
        handle === HOME_MAILBOX ? { sessionId: HOME_SESSION, dispatchId: null } : null,
      getCliCommand: () => 'orca',
      senderSnapshot: (party) => ({ party, name: party.address, agent: null }),
      host: chatHost.host()
    })

    expect(restarted.owedNow(itemSessionId, waitingCard.body.from!, db)).toBe('owed')

    restarted.withdrawStale([HOME_MAILBOX])
    await vi.waitFor(() => expect(chatHost.wokeSessions).toContain(itemSessionId))

    expect(chatHost.withdrawnOps).toHaveLength(0)
    expect(chatHost.sentOrder).toHaveLength(1)

    waitingCard.state = 'accepted'
    restarted.withdrawStale([HOME_MAILBOX])
    await vi.waitFor(() => expect(db.getStructuredMailSends(HOME_MAILBOX)).toHaveLength(0))

    expect(chatHost.sentOrder).toHaveLength(1)
    expect(db.getMessageById('msg_restart_1')?.read).toBe(1)

    // A fresh router after restart hydrates from SQLite, serves the snapshot, and publishes the Home note.
    const restartedNotes: BotItemTurnReplyNote[] = []
    const restartedRouter = new BotItemTurnRouter<typeof TEST_BOT>({
      resolveHomeBot: (sessionId) =>
        sessionId === HOME_SESSION ? { bot: TEST_BOT, homeSessionId: HOME_SESSION } : null,
      isGroupMember: () => false,
      isConnectorBound: () => false,
      readItem: async () => ({ uid: ITEM_UID, ownerBotId: BOT_ID, number: 42, title: 'Fix query' }),
      readSnapshot: async (uid, owe) => `SNAPSHOT:${uid}:owe=${owe}`,
      startItemSession: async () => itemSessionId,
      isSessionAlive: (sessionId) => chatHost.aliveSessions.has(sessionId),
      closeUnusedSession: async () => undefined,
      releaseSession: async (sessionId) => {
        releasedSessions.push(sessionId)
      },
      hasPendingWork: async () => false,
      readTurn: async () => ({
        reply: 'Recovered answer after restart.',
        messageIds: ['msg_restart_1']
      }),
      publishHomeNote: async (_botId, _home, note) => {
        restartedNotes.push(note)
      },
      store: new BotItemTurnStore(() => db)
    })

    expect(restartedRouter.isItemTurnSession(itemSessionId)).toBe(true)
    expect(await restartedRouter.turnSnapshot(itemSessionId, BOT_ID)).toBe(
      `SNAPSHOT:${ITEM_UID}:owe=true`
    )
    await restartedRouter.turnEnded(itemSessionId, 'turn_after_restart', { outcome: 'success' })
    await vi.waitFor(() => expect(restartedNotes).toHaveLength(1))
    expect(restartedNotes[0]!.reply).toBe('Recovered answer after restart.')
    expect(releasedSessions).toContain(itemSessionId)
  })

  it('re-selects and delivers a delegated resend to Home in the same pass when the delegated session is gone', async () => {
    const goneSession = '00000000-0000-4000-8000-000000000088'
    makeItemCommentMail(db, 'msg_resend_gone', ITEM_UID, 42)
    const fixedTs = 1_700_000_000_000
    db.reserveStructuredMailSend({
      mailbox_handle: HOME_MAILBOX,
      message_id: 'msg_resend_gone',
      session_id: goneSession,
      operation_id: `${String(fixedTs).padStart(13, '0')}-${'a'.repeat(32)}`,
      minted_at_ms: fixedTs,
      delegated_from_session_id: HOME_SESSION
    })

    const { delivery } = createHarness({
      startItemSession: async () => {
        throw new Error('force fallback to Home')
      }
    })
    delivery.deliverForHandle(HOME_MAILBOX)
    await vi.waitFor(() => expect(chatHost.sentOrder).toHaveLength(1))
    expect(chatHost.sentOrder[0]!.sessionId).toBe(HOME_SESSION)
  })

  it('closes late-created sessions after startItemSession timeout and cleans up via forgetSession', async () => {
    let resolveLate!: (id: string) => void
    const lateSession = '00000000-0000-4000-8000-000000000066'
    const { router, delivery } = createHarness({
      sessionStartDeadlineMs: 10,
      startItemSession: () =>
        new Promise<string>((resolve) => {
          resolveLate = resolve
        })
    })

    makeItemCommentMail(db, 'msg_timeout_1', ITEM_UID, 42)
    delivery.deliverForHandle(HOME_MAILBOX)
    await vi.waitFor(() => expect(chatHost.sentOrder).toHaveLength(1))
    expect(chatHost.sentOrder[0]!.sessionId).toBe(HOME_SESSION)

    chatHost.aliveSessions.add(lateSession)
    resolveLate(lateSession)
    await vi.waitFor(() => expect(closedSessions).toContain(lateSession))

    // forgetSession removes tracked state so abandoned sessions do not leak.
    router.forgetSession(lateSession)
    expect(router.isItemTurnSession(lateSession)).toBe(false)
  })

  it('never leaks NO_REPLY into Home notes and uses the bot item comment when the bot answered on the item', async () => {
    const { router, delivery } = createHarness({
      readTurn: async () => ({ reply: 'NO_REPLY', messageIds: ['msg_quiet_comment'] }),
      readBotItemCommentSince: async () => 'Answered directly on the item.'
    })

    makeItemCommentMail(db, 'msg_quiet_comment', ITEM_UID, 42)
    delivery.deliverForHandle(HOME_MAILBOX)
    await vi.waitFor(() => expect(chatHost.sentOrder).toHaveLength(1))
    const session = chatHost.sentOrder[0]!.sessionId

    await router.turnEnded(session, 'turn_quiet', { outcome: 'success' })
    await vi.waitFor(() => expect(publishedNotes).toHaveLength(1))
    expect(publishedNotes[0]!.note.reply).toBe('Answered directly on the item.')
    expect(itemTurnHomeNoteBody(publishedNotes[0]!.note).text).not.toContain('NO_REPLY')
    expect(itemTurnHomeNoteBody(publishedNotes[0]!.note).text).not.toContain('orca://')
  })

  it('reconciles parked mailbox watches without recreating unchanged subscriptions', () => {
    let watchCalls = 0
    let unwatchCalls = 0
    const parking = new StructuredMailboxParking({
      watchJournal: () => {
        watchCalls += 1
        return () => {
          unwatchCalls += 1
        }
      },
      onActivity: () => undefined
    })

    parking.reconcile(HOME_MAILBOX, [HOME_SESSION, 'item-1', 'item-2'])
    expect(watchCalls).toBe(3)
    expect(unwatchCalls).toBe(0)

    parking.reconcile(HOME_MAILBOX, [HOME_SESSION, 'item-1', 'item-2'])
    expect(watchCalls).toBe(3)
    expect(unwatchCalls).toBe(0)

    parking.reconcile(HOME_MAILBOX, [HOME_SESSION, 'item-2'])
    expect(watchCalls).toBe(3)
    expect(unwatchCalls).toBe(1)
  })
})
