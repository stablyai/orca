import { afterEach, expect, it, vi } from 'vitest'
import { agentSessionFailureFact } from '#shared/agent-session/failures/agent-session-failure'
import { agentSessionFailureWords } from '#shared/agent-session/failures/agent-session-failure-words'
import {
  agentJournalItemKey,
  agentJournalSubmissionKey
} from '#shared/agent-session/journal/agent-session-journal-item-key'
import { AGENT_JOURNAL_THREAD_SCOPE } from '#shared/agent-session/journal/agent-session-journal-types'
import { agentSessionConversationCommandFields } from '#shared/agent-session/conversation-context/agent-session-conversation-command'
import { envelope } from '../../external-conversations/external-conversation-chat'
import { folderWorkspaceKey } from '#shared/workspace/identity/workspace-scope'
import { setStructuredAgentSessionHost } from '../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import {
  HOST_TEST_LOCATION,
  HOST_TEST_NOW,
  HOST_TEST_THREAD as THREAD,
  hostTestMessage,
  hostTestOperationId
} from '../../native-chat/agent-session-wire/host/testing/structured-agent-session-host-test-data.test-fixture'
import {
  createQueuedMessageTestRig,
  QUEUED_RIG_CALLER
} from '../../native-chat/agent-session-wire/host/testing/structured-agent-session-queued-message-rig.test-fixture'
import { createTestParams } from '../../native-chat/agent-session-wire/host/testing/structured-agent-session-create.test-fixture'
import { OrchestrationDb } from '../../runtime/orchestration/db/orchestration-db'
import type { OrcaRuntimeService } from '../../runtime/orca-runtime'
import { makeTestBot } from '../core/bot.test-fixture'
import { SqlAgentSessionJournal } from '../../native-chat/agent-session-journal/store/journal-sql-store'
import { eventually } from '../../native-chat/agent-session-wire/host/testing/structured-agent-session-queued-message-rig-provider.test-fixture'
import { busy, room, setup } from '../groups/bot-group-recovery.test-fixture'
import { botMailOwner } from '../groups/bot-group-runtime'
import { runSender } from '../runs/bot-run-result-note'
import { deliver } from './bot-chat-delivery'
import { stopPausedBot } from './bot-pause-stop'
import { chatPaused, releaseHeldBotMail } from './bot-paused-mail'
import { groupMailHeld } from '../groups/bot-group-held-mail'

const CHAT = '00000000-0000-4000-8000-0000000000a1'
let dispose: (() => Promise<void>) | undefined
afterEach(async () => {
  vi.restoreAllMocks()
  await dispose?.()
  dispose = undefined
})

async function pausableChat() {
  const bot = makeTestBot({ folderWorkspaceId: 'pip-home', chatSessionId: CHAT })
  const switches = { bots: true }
  const db = new OrchestrationDb(':memory:')
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: pausing reads only the bots, the workers and the mail redrive.
  const runtime = {
    parts: {
      bots: { records: { enabled: () => switches.bots, list: () => [bot] } },
      orchestration: { getOrchestrationDb: () => db },
      mail: { structuredSessionMail: { redrive: () => {} } }
    }
  } as unknown as OrcaRuntimeService
  const rig = await createQueuedMessageTestRig({
    sessionId: CHAT,
    agent: 'claude',
    restartable: true,
    location: {
      ...HOST_TEST_LOCATION,
      workspaceId: folderWorkspaceKey('pip-home'),
      workspaceKind: 'folder'
    },
    hostDeps: {
      chatPaused: (...asked) => chatPaused(runtime, ...asked),
      assertQueuedMessageAllowed: () => {}
    }
  })
  setStructuredAgentSessionHost(rig.host)
  dispose = async () => {
    setStructuredAgentSessionHost(null)
    await rig.dispose()
    db.close()
  }
  return { bot, switches, runtime, rig }
}

it('stops the running turn on pause and starts nothing until the bot is resumed', async () => {
  const { bot, runtime, rig } = await pausableChat()
  await rig.workingSend()
  const queued = rig.send('then this', 'queue-if-active')
  await queued.result
  expect(rig.cancelTurn).not.toHaveBeenCalled()

  bot.paused = true
  await stopPausedBot(runtime, bot)
  expect(rig.cancelTurn).toHaveBeenCalledOnce()

  const fence = rig.store.getRecord(CHAT)!.lease.runtimeFence
  const typed = rig.send('and now this', undefined, { fence })
  expect(await typed.result).toMatchObject({
    ok: false,
    refusal: { code: 'agent_session_operation_invalid', details: { reason: 'botPaused' } }
  })
  expect(await rig.submission(typed.id, CHAT)).toBeUndefined()
  expect(await rig.resume()).toMatchObject({
    ok: false,
    refusal: { details: { reason: 'botPaused' } }
  })
  expect(await rig.drafts(CHAT)).toEqual([{ messageId: queued.id, state: 'waiting' }])

  const fields = agentSessionConversationCommandFields('compact')
  expect(
    await rig.host.conversationCommand(QUEUED_RIG_CALLER, {
      envelope: envelope(
        rig.host,
        { sessionId: CHAT },
        'agentSession.conversationCommand',
        fields
      )!,
      command: 'compact',
      idle: true
    })
  ).toMatchObject({ ok: false, refusal: { details: { reason: 'botPaused' } } })

  bot.paused = false
  releaseHeldBotMail(runtime, bot)
  const again = rig.send('and now this', undefined, { fence })
  expect(await again.result).toMatchObject({ ok: true })
})

it('takes what a person sends while bots are off, and still starts nothing by itself', async () => {
  const { bot, switches, runtime, rig } = await pausableChat()
  await rig.workingSend()
  const queued = rig.send('then this', 'queue-if-active')
  await queued.result
  bot.paused = true
  await stopPausedBot(runtime, bot)

  switches.bots = false
  const startsNothing = () => {
    expect(groupMailHeld(runtime, CHAT)).toBe(true)
    // Asked by a usage-limit continue, a restart and compacting at rest.
    expect(rig.host.deps.chatPaused?.(CHAT)).toBe(true)
  }
  startsNothing()
  rig.host.queued.refresh(CHAT)
  await rig.host.serialize(CHAT, async () => {})
  expect(await rig.drafts(CHAT)).toEqual([{ messageId: queued.id, state: 'waiting' }])

  expect(await rig.resume()).toMatchObject({ ok: true })
  await eventually(async () => expect(await rig.handoff(queued.id)).toBeDefined())
  const fence = rig.store.getRecord(CHAT)!.lease.runtimeFence
  expect(await rig.send('and now this', undefined, { fence }).result).toMatchObject({ ok: true })
  startsNothing()

  switches.bots = true
  expect(await rig.send('one more', undefined, { fence }).result).toMatchObject({
    ok: false,
    refusal: { details: { reason: 'botPaused' } }
  })
})

it("passes over an automation's card while bots are off, and runs it once the bot is resumed", async () => {
  const { bot, switches, runtime, rig } = await pausableChat()
  const working = await rig.workingSend()
  const automation = { internal: true, origin: 'automation-run' } as const
  const run = rig.send('daily report', 'queue-if-active', automation)
  await run.result
  const own = rig.send('then this', 'queue-if-active')
  await own.result
  bot.paused = true
  await stopPausedBot(runtime, bot)
  switches.bots = false

  expect(await rig.resume()).toMatchObject({ ok: true })
  await rig.settleRejected(working, 'stopped')
  await eventually(async () => expect(await rig.handoff(own.id)).toBeDefined())
  const waiting = [{ messageId: run.id, state: 'waiting' }]
  expect(await rig.drafts(CHAT)).toEqual(waiting)
  const fence = rig.store.getRecord(CHAT)!.lease.runtimeFence
  expect(await rig.send('and now this', undefined, { fence }).result).toMatchObject({ ok: true })
  rig.host.queued.refresh(CHAT)
  await rig.host.serialize(CHAT, async () => {})
  expect(await rig.handoff(run.id)).toBeUndefined()
  expect((await rig.drafts(CHAT))[0]).toEqual(waiting[0])

  switches.bots = true
  bot.paused = false
  releaseHeldBotMail(runtime, bot)
  await rig.settleRejected(await rig.handoffId(own.id), 'done')
  await eventually(async () => expect(await rig.handoff(run.id)).toBeDefined())
})

it("refuses an automation's result while bots are off", async () => {
  const { bot, switches, rig } = await pausableChat()
  bot.paused = true
  switches.bots = false
  const from = runSender('00000000-0000-4000-8000-0000000000a4', 'Daily')
  expect(await deliver(rig.host, rig.host, bot.id, CHAT, 'All watered.', from)).toMatchObject({
    outcome: { kind: 'refused', refusal: { details: { reason: 'botPaused' } } }
  })
  expect(await rig.drafts(CHAT)).toEqual([])
})

it('refuses mail already on its way when the bot is paused and bots go off', async () => {
  const { bot, switches, rig } = await pausableChat()
  const lane = Promise.withResolvers<void>()
  void rig.host.serialize(CHAT, () => lane.promise)
  const from = {
    kind: 'agent',
    senders: [],
    orchestration: { message: 'mail-notice', mailbox: 'home', dispatchId: null, messages: [] }
  } as const
  const mail = rig.send('You have mail.', 'queue-if-active', { internal: true, from })
  bot.paused = true
  switches.bots = false
  lane.resolve()
  expect(await mail.result).toMatchObject({
    ok: false,
    refusal: { details: { reason: 'botPaused' } }
  })
})

it('never ends a message sent right after Resume, however late the Stop is', async () => {
  const { bot, runtime, rig } = await pausableChat()
  await rig.workingSend()
  // Keeps the chat busy, so the Stop acts only after the bot was resumed and written to.
  const busy = Promise.withResolvers<void>()
  void rig.host.serialize(CHAT, () => busy.promise)
  bot.paused = true
  const stopped = stopPausedBot(runtime, bot)
  bot.paused = false
  releaseHeldBotMail(runtime, bot)
  const next = rig.workingSend({ fence: rig.store.getRecord(CHAT)!.lease.runtimeFence })
  busy.resolve()
  await stopped
  const id = await next
  expect(rig.cancelTurn).toHaveBeenCalledOnce()
  expect((await rig.submission(id))?.dispatchState).toBe('pending')
})

async function pausableSeat() {
  const bot = makeTestBot({ id: 'scout' })
  const other = makeTestBot({ id: 'other' })
  const group = room()
  const seat = group.members[0].sessionId
  const redrive = vi.fn()
  const { groups, store } = setup({
    bots: { records: { enabled: () => true, list: () => [bot, other] } },
    parts: { mail: { structuredSessionMail: { redrive } } }
  })
  store.put(group)
  const { runtime } = groups
  const rig = await createQueuedMessageTestRig({
    sessionId: seat,
    restartable: true,
    hostDeps: {
      chatPaused: (...asked) => chatPaused(runtime, ...asked),
      assertQueuedMessageAllowed: () => {}
    }
  })
  setStructuredAgentSessionHost(rig.host)
  dispose = async () => {
    setStructuredAgentSessionHost(null)
    await rig.dispose()
  }
  const working = await rig.workingSend()
  return { bot, other, store, seat, redrive, runtime, rig, working }
}

it("holds a group seat's posts and worker reports until Resume", async () => {
  const { bot, store, seat, redrive, runtime, rig } = await pausableSeat()
  const post = rig.send('and the ferns?', 'queue-if-active')
  await post.result
  const mail = botMailOwner(runtime)
  expect(mail.mailHeld(seat, 'run:release')).toBe(false)

  bot.paused = true
  await stopPausedBot(runtime, bot)
  expect(rig.cancelTurn).toHaveBeenCalledOnce()
  expect(mail.mailHeld(seat, 'run:release')).toBe(true)
  expect(await rig.drafts()).toEqual([{ messageId: post.id, state: 'waiting' }])

  bot.paused = false
  vi.spyOn(store, 'list').mockImplementationOnce(busy)
  releaseHeldBotMail(runtime, bot)
  expect(mail.mailHeld(seat, 'run:release')).toBe(false)
  await eventually(() => expect(redrive).toHaveBeenCalledWith(seat))
  await eventually(async () => expect(await rig.handoff(post.id)).toBeDefined())
})

it.each([
  { paused: 'no bot', busyReads: Infinity },
  { paused: 'another bot', busyReads: 3 }
])('runs a waiting group post through busy room reads with $paused paused', async (reads) => {
  const { other, store, rig, working } = await pausableSeat()
  const post = rig.send('and the ferns?', 'queue-if-active')
  await post.result
  other.paused = reads.paused === 'another bot'
  const lookup = store.memberOf.bind(store)
  let left = reads.busyReads
  vi.spyOn(store, 'memberOf').mockImplementation((id) => (left-- > 0 ? busy() : lookup(id)))
  await rig.settleRejected(working, 'no')
  await eventually(async () => expect(await rig.handoff(post.id)).toBeDefined())
})

it('stops a message whose chat is only waking up when the bot is paused', async () => {
  const { bot, runtime, rig } = await pausableChat()
  await rig.workingSend()
  await rig.stop()
  await eventually(() => expect(rig.host.loadedSessionIds()).toEqual([]))
  rig.dispatch.mockClear()
  const fence = rig.store.getRecord(CHAT)!.lease.runtimeFence
  const { id, result } = rig.send('water the plants', undefined, { fence })
  await result
  expect(rig.host.loadedSessionIds()).toEqual([])
  bot.paused = true
  await stopPausedBot(runtime, bot)
  await rig.host.collaboratorsForTests().conversationDelivery.loop.wake(CHAT)
  expect(rig.dispatch).not.toHaveBeenCalled()
  expect((await rig.submission(id))?.dispatchState).toBe('rejected')
})

it('leaves the usage-limit hold of a chat at rest, and its continue, as they were', async () => {
  const { bot, seat, runtime, rig, working } = await pausableSeat()
  await rig.settleAccepted(working, 'working')
  const { queuedMessages, reads } = rig.journal()
  const turn = { provider: 'codex', threadId: THREAD, turnId: 'limited', ordinal: 0 } as const
  const turnRow = (
    end: { state: 'running' } | { state: 'completed'; completedAt: number; outcome: 'failure' }
  ) =>
    rig.journal().appendItem(
      turn,
      {
        kind: 'turn',
        turnId: turn.turnId,
        startedAt: HOST_TEST_NOW,
        userItemId: agentJournalSubmissionKey(working),
        ...end
      },
      { fence: 1, turnScope: AGENT_JOURNAL_THREAD_SCOPE }
    )
  await turnRow({ state: 'running' })
  await rig.send('and the ferns?', 'queue-if-active').result
  await rig.journal().appendItem(
    { provider: 'orca', clientMessageId: 'limit' },
    {
      kind: 'status',
      ...agentSessionFailureWords(
        agentSessionFailureFact('usageLimitReached', {
          usageLimit: { resetsAt: HOST_TEST_NOW + 3_600_000 }
        }),
        { surface: 'row' }
      )
    },
    { fence: 1, turnScope: { kind: 'turn', turnItemId: agentJournalItemKey(turn) } }
  )
  await turnRow({ state: 'completed', completedAt: HOST_TEST_NOW, outcome: 'failure' })
  const held = await queuedMessages.pauses()
  const cut = await reads.usageLimitCut()
  expect(held).toMatchObject([{ reason: 'failed', room: 'waits' }])
  expect(cut).toBeTruthy()

  bot.paused = true
  await stopPausedBot(runtime, bot)
  bot.paused = false
  releaseHeldBotMail(runtime, bot)
  await rig.host.serialize(seat, async () => {})
  expect(await rig.journal().queuedMessages.pauses()).toEqual(held)
  expect(await rig.journal().reads.usageLimitCut()).toEqual(cut)
  expect(rig.cancelTurn).not.toHaveBeenCalled()
})

it.each([
  { saved: true, refused: false, cards: 1 },
  { saved: true, refused: true, cards: 0 },
  { saved: false, refused: false, cards: 0 }
])(
  'never runs the first message of a new chat when the pause lands as its tab opens (hold saved: $saved, refused: $refused)',
  async ({ saved, refused, cards }) => {
    const { bot, rig } = await pausableChat()
    const write = SqlAgentSessionJournal.prototype.write
    vi.spyOn(SqlAgentSessionJournal.prototype, 'write').mockImplementation(function (
      this: SqlAgentSessionJournal,
      ...args
    ) {
      return !saved && args[0].kind === 'hold-unsent'
        ? Promise.reject(new Error('disk full'))
        : write.apply(this, args)
    })
    const id = '00000000-0000-4000-8000-0000000000a2'
    const firstMessage = { clientMessageId: hostTestOperationId(), body: hostTestMessage('Water') }
    const params = {
      ...createTestParams(firstMessage, {}, id),
      location: {
        ...HOST_TEST_LOCATION,
        workspaceId: folderWorkspaceKey('pip-home'),
        workspaceKind: 'folder' as const
      }
    }
    const created = await rig.host.create(QUEUED_RIG_CALLER, params, {
      firstMessage,
      beforeDelivery: () => !refused,
      publishTab: async () => {
        bot.paused = true
      }
    })
    expect(created).toMatchObject({ ok: true })
    await rig.host.collaboratorsForTests().conversationDelivery.loop.wake(id)
    expect(await rig.drafts(id)).toHaveLength(cards)
    expect(rig.dispatch).not.toHaveBeenCalled()
    expect(await rig.submission(firstMessage.clientMessageId, id)).toMatchObject({
      dispatchState: 'rejected'
    })
  }
)

it("runs the first message of a new chat in a paused bot's home while bots are off", async () => {
  const { bot, switches, rig } = await pausableChat()
  bot.paused = true
  switches.bots = false
  const id = '00000000-0000-4000-8000-0000000000a3'
  const firstMessage = { clientMessageId: hostTestOperationId(), body: hostTestMessage('Water') }
  const params = {
    ...createTestParams(firstMessage, {}, id),
    location: {
      ...HOST_TEST_LOCATION,
      workspaceId: folderWorkspaceKey('pip-home'),
      workspaceKind: 'folder' as const
    }
  }
  expect(await rig.host.create(QUEUED_RIG_CALLER, params, { firstMessage })).toMatchObject({
    ok: true
  })
  expect(await rig.drafts(id)).toEqual([])
  expect((await rig.submission(firstMessage.clientMessageId, id))?.dispatchState).not.toBe(
    'rejected'
  )
})
