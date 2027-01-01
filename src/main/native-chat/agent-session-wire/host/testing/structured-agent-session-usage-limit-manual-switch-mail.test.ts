import { expect, it, vi } from 'vitest'
import {
  agentJournalItemKey,
  agentJournalSubmissionKey
} from '#shared/agent-session/journal/agent-session-journal-item-key'
import { agentSessionFailureFact } from '#shared/agent-session/failures/agent-session-failure'
import { agentSessionFailureWords } from '#shared/agent-session/failures/agent-session-failure-words'
import { AGENT_JOURNAL_THREAD_SCOPE } from '#shared/agent-session/journal/agent-session-journal-types'
import type { ProviderRateLimits } from '#shared/agent-usage/rate-limits/rate-limit-types'
import type { AutomaticSwitchAdapter } from '../../../../providers/accounts/automatic-switch-adapter'
import { AgentSessionPreDispatchError } from '../../operations/structured-agent-session-operation-settlement'
import type { UsageLimitSweepDeps } from '../../recovery/structured-agent-session-host-background'
import { usageLimitRefusal } from '../../delivery/structured-agent-session-queued-gate'
import {
  HOST_TEST_NOW as NOW,
  HOST_TEST_SESSION as SESSION,
  hostTestMessage
} from './structured-agent-session-host-test-data.test-fixture'
import { eventually } from './structured-agent-session-queued-message-rig-provider.test-fixture'
import {
  appendRunningTurn,
  appendUsageLimitedTurn
} from './structured-agent-session-usage-limited-turn.test-fixture'
import {
  LIMITED,
  completeTurn,
  flushModelDivider,
  switchUsageLimitedChatModel,
  publishedQueue,
  queueActions,
  reading
} from './structured-agent-session-usage-limit-relaunched-chat.test-fixture'
import {
  mailNotice,
  manualPickChat,
  taskBrief
} from './structured-agent-session-usage-limit-manual-pick-chat.test-fixture'

it('releases held mail and task briefs after a manual pick only when automatic switching is off', async () => {
  const {
    current,
    host,
    fence,
    journal,
    pickB,
    queueAgent,
    ready,
    setSwitchingOn,
    hostContinues,
    pass
  } = await manualPickChat({ switchingOn: true })
  const j = await journal()
  await j.queuedMessages.insert({ messageId: 'draft', body: hostTestMessage('my draft') })
  const mailCard = await queueAgent('check the build', mailNotice())
  const briefCard = await queueAgent('follow up', taskBrief())

  expect((await publishedQueue(host)).messages.map(({ limitHeld }) => limitHeld)).toEqual([
    true,
    true,
    true
  ])

  await pickB(1_000)
  expect(await pass(1_000, reading(0, NOW + 1_000))).toEqual([])
  expect(await pass(20_000, reading(0, NOW + 20_000))).toEqual([])
  expect(j.queuedMessages.releasedMailTurn).toBeUndefined()
  expect(await current.handoff(mailCard)).toBeUndefined()
  expect(await current.handoff(briefCard)).toBeUndefined()
  expect(await j.queuedMessages.get('draft')).toMatchObject({ state: 'waiting' })
  expect((await publishedQueue(host)).messages.map(({ limitHeld }) => limitHeld)).toEqual([
    true,
    true,
    true
  ])

  expect(await j.reads.usageLimitCut()).not.toBeNull()
  expect(
    await usageLimitRefusal(
      { now: () => NOW + 20_000, readStatusSummary: host.readStatusSummary },
      { sessionId: SESSION, journal: j },
      current.store.getRecord(SESSION)
    )
  ).toBeNull()

  setSwitchingOn(false)
  expect(await pass(20_000, reading(0, NOW + 20_000))).toEqual([])
  await ready()
  await eventually(async () => expect(await j.reads.pendingSubmissions()).toEqual([]))
  expect(await pass(30_000, reading(0, NOW + 30_000))).toEqual([])
  await eventually(async () =>
    expect((await current.handoff(mailCard))?.handedOverAt).toBeDefined()
  )
  expect(await hostContinues()).toEqual([])
  expect(
    await usageLimitRefusal(
      { now: () => NOW + 30_000, readStatusSummary: host.readStatusSummary },
      { sessionId: SESSION, journal: j },
      current.store.getRecord(SESSION)
    )
  ).toBeNull()
  expect(
    (await publishedQueue(host)).messages.map(({ messageId, limitHeld }) => ({
      messageId,
      limitHeld
    }))
  ).toEqual([
    { messageId: 'draft', limitHeld: undefined },
    { messageId: briefCard, limitHeld: undefined }
  ])

  await completeTurn(current, j, fence, await current.handoffId(mailCard), NOW + 30_001, 'mail-1')
  await eventually(async () =>
    expect((await current.handoff(briefCard))?.handedOverAt).toBeDefined()
  )
  await completeTurn(current, j, fence, await current.handoffId(briefCard), NOW + 30_002, 'brief-1')
  expect(await j.queuedMessages.pauses()).toMatchObject([{ messageIds: ['draft'] }])
  expect(await j.queuedMessages.get('draft')).toMatchObject({ state: 'waiting' })
  expect(
    (await publishedQueue(host)).messages.map(({ messageId, limitHeld }) => ({
      messageId,
      limitHeld
    }))
  ).toEqual([{ messageId: 'draft', limitHeld: undefined }])
})

it('holds mail, briefs and queued sends while the picked account has no usage, then lets them go once it has room', async () => {
  const { current, host, fence, journal, pickB, queueAgent, ready, pass } = await manualPickChat({
    switchingOn: false
  })
  const j = await journal()
  await j.queuedMessages.insert({ messageId: 'draft', body: hostTestMessage('my draft') })
  const mailCard = await queueAgent('check the build', mailNotice())
  const briefCard = await queueAgent('follow up', taskBrief())
  const actions = queueActions({ current, fence, host, journal: j })

  await pickB(1_000)
  expect(await pass(1_000, reading(100, NOW + 1_000, NOW + 7_200_000))).toEqual([])
  expect(await pass(30_000, reading(100, NOW + 30_000, NOW + 7_200_000))).toEqual([])
  expect(j.queuedMessages.releasedMailTurn).toBeUndefined()
  expect(await current.handoff(mailCard)).toBeUndefined()
  expect(await current.handoff(briefCard)).toBeUndefined()
  expect((await publishedQueue(host)).messages.map(({ limitHeld }) => limitHeld)).toEqual([
    true,
    true,
    true
  ])
  expect(await actions.send(mailCard)).toBe(LIMITED)
  expect(await actions.send('draft')).toBe(LIMITED)
  expect(await actions.sendAll()).toBe(LIMITED)
  expect(await actions.resume()).toBe(LIMITED)

  const spentNoReset: ProviderRateLimits = {
    ...reading(100, NOW + 40_000),
    weekly: { usedPercent: 100, windowMinutes: 10_080, resetsAt: null, resetDescription: null }
  }
  expect(await pass(40_000, spentNoReset)).toEqual([])
  expect(await current.handoff(mailCard)).toBeUndefined()
  expect(await actions.send(mailCard)).toBe(LIMITED)

  expect(await pass(50_000, reading(0, NOW + 50_000))).toEqual([])
  expect(await j.reads.usageLimitCut()).not.toBeNull()
  expect(
    await usageLimitRefusal(
      { now: () => NOW + 50_000, readStatusSummary: host.readStatusSummary },
      { sessionId: SESSION, journal: j },
      current.store.getRecord(SESSION)
    )
  ).toBeNull()
  expect(await pass(70_000, reading(0, NOW + 70_000))).toEqual([])
  await ready()
  await eventually(async () => expect(await j.reads.pendingSubmissions()).toEqual([]))
  expect(await pass(80_000, reading(0, NOW + 80_000))).toEqual([])
  await eventually(async () =>
    expect((await current.handoff(mailCard))?.handedOverAt).toBeDefined()
  )
  expect((await publishedQueue(host)).messages.every(({ limitHeld }) => !limitHeld)).toBe(true)
  await completeTurn(current, j, fence, await current.handoffId(mailCard), NOW + 80_001, 'mail-2')
  await eventually(async () =>
    expect((await current.handoff(briefCard))?.handedOverAt).toBeDefined()
  )
  await completeTurn(current, j, fence, await current.handoffId(briefCard), NOW + 80_002, 'brief-2')
  expect(await j.queuedMessages.get('draft')).toMatchObject({ state: 'waiting' })
  expect(
    (await publishedQueue(host)).messages.map(({ messageId, limitHeld }) => ({
      messageId,
      limitHeld
    }))
  ).toEqual([{ messageId: 'draft', limitHeld: undefined }])
  expect(await actions.send('draft')).toBe('done')
})

it('holds mail again when a released mail turn hits a limit on the picked account, including after restart', async () => {
  const { current, host, journal, pickB, queueAgent, ready, rest, pass } = await manualPickChat()
  const mail1 = await queueAgent('first mail', mailNotice())

  await pickB(1_000)
  expect(await pass(1_000, reading(0, NOW + 1_000))).toEqual([])
  expect(await pass(20_000, reading(0, NOW + 20_000))).toEqual([])
  await ready()
  await eventually(async () =>
    expect(await (await journal()).reads.pendingSubmissions()).toEqual([])
  )
  expect(await pass(30_000, reading(0, NOW + 30_000))).toEqual([])
  await eventually(async () => expect((await current.handoff(mail1))?.handedOverAt).toBeDefined())
  const mail1Id = await current.handoffId(mail1)
  const j = await journal()
  const mail1Fence = current.store.getRecord(SESSION)!.lease.runtimeFence
  expect(current.store.getRecord(SESSION)?.launchedAccount?.accountId).toBe('b')
  await current.settleAccepted(mail1Id, 'mail-1')
  await j.appendLifecycleBatch({
    settlementId: 'mail-limited',
    fence: mail1Fence,
    mutations: [
      {
        kind: 'item',
        itemId: agentJournalItemKey({ provider: 'orca', clientMessageId: 'mail-limited' }),
        body: {
          kind: 'turn',
          turnId: 'mail-limited',
          providerTurnId: 'mail-limited',
          state: 'completed',
          outcome: 'failure',
          startedAt: NOW + 30_001,
          completedAt: NOW + 30_001,
          userItemId: agentJournalSubmissionKey(mail1Id)
        },
        turnScope: AGENT_JOURNAL_THREAD_SCOPE
      },
      {
        kind: 'item',
        itemId: agentJournalItemKey({ provider: 'orca', clientMessageId: 'mail-limited-limit' }),
        body: {
          kind: 'status',
          ...agentSessionFailureWords(
            agentSessionFailureFact('usageLimitReached', {
              usageLimit: { resetsAt: NOW + 7_200_000 }
            }),
            { surface: 'row' }
          )
        },
        turnScope: {
          kind: 'turn',
          turnItemId: agentJournalItemKey({ provider: 'orca', clientMessageId: 'mail-limited' })
        }
      }
    ]
  })
  expect(await j.reads.usageLimitCut()).toMatchObject({
    turnItemId: agentJournalItemKey({ provider: 'orca', clientMessageId: 'mail-limited' }),
    resetsAt: NOW + 7_200_000
  })
  const mail2 = await queueAgent('second mail', mailNotice())
  await rest()

  expect(await pass(50_000, reading(0, NOW + 50_000))).toEqual([])
  expect(j.queuedMessages.releasedMailTurn).toBeUndefined()
  expect(await current.handoff(mail2)).toBeUndefined()
  expect(await j.queuedMessages.get(mail2)).toMatchObject({ state: 'waiting' })
  expect((await publishedQueue(host)).messages).toEqual([
    expect.objectContaining({ messageId: mail2, limitHeld: true })
  ])

  current.host.usageLimitContinue.dispose()
  await current.crashRestartHostFromDisk()
  await current.store.setSessionTabVisibility(SESSION, true)
  expect(await pass(70_000, reading(0, NOW + 70_000))).toEqual([])
  expect((await journal()).queuedMessages.releasedMailTurn).toBeUndefined()
  expect(await current.handoff(mail2)).toBeUndefined()
  expect(await (await journal()).queuedMessages.get(mail2)).toMatchObject({ state: 'waiting' })
})

it('still releases group mail after the group wait on a resetless limit with switching on', async () => {
  const sessionId = 'bot-group-member-pick'
  const { current, host, pickB, queueAgent, pass } = await manualPickChat({
    sessionId,
    reset: null,
    switchingOn: true
  })
  const mailCard = await queueAgent('group follow-up', mailNotice())

  await pickB(1_000)
  expect(await pass(1_000, reading(0, NOW + 1_000))).toEqual([])
  expect(await current.handoff(mailCard)).toBeUndefined()
  expect((await publishedQueue(host, sessionId)).messages).toEqual([
    expect.objectContaining({ messageId: mailCard, limitHeld: true })
  ])

  expect(await pass(11 * 60_000, reading(0, NOW + 11 * 60_000))).toEqual([])
  await eventually(async () =>
    expect((await current.handoff(mailCard))?.handedOverAt).toBeDefined()
  )
  expect((await publishedQueue(host, sessionId)).messages).toEqual([])
})

it.each([
  [SESSION, 'old-model', undefined, false],
  ['bot-group-member-model-switch', 'old-model', undefined, false],
  ['bot-group-member-reported', null, 'reported', false],
  ['bot-group-member-unknown', null, undefined, false],
  ['bot-group-member-composer-reported', null, 'reported', true],
  ['bot-group-member-composer-unknown', null, undefined, true]
] as const)(
  'continues on the picked model, then hands over the held mail (%s)',
  async (sessionId, model, reported, composer) => {
    const chat = await manualPickChat({ sessionId, read: true, model })
    if (reported) {
      await chat.current.store.replaceSessionOptions({
        sessionId,
        fence: chat.fence(),
        options: { model: reported },
        now: NOW + 1000
      })
    }
    expect(await chat.current.host.readUsageLimitContinue(sessionId)).toMatchObject({
      state: 'scheduled'
    })
    if (reported) {
      // Asleep, so the first pick sends nothing before the second one undoes it.
      chat.waits.asleep = true
      await chat.switchModel('other-model', 5_000, composer)
      await flushModelDivider(chat.current, sessionId, NOW + 5_001)
      await chat.switchModel(reported, 10_000, composer)
      await flushModelDivider(chat.current, sessionId, NOW + 10_001)
      chat.waits.asleep = false
    }
    const mail = await chat.queueAgent('run on the new model', mailNotice())
    expect(await chat.pass(15_000, null)).toEqual([])
    expect((await chat.journal()).queuedMessages.releasedMailTurn).toBeUndefined()
    expect(await chat.current.handoff(mail)).toBeUndefined()

    await chat.switchModel('new-model', 20_000, composer)
    const record = chat.current.store.getRecord(sessionId)
    const change = composer ? record?.lastModelPick : record?.pendingModelChange
    expect(change?.fromModel).toBe(reported ?? model ?? undefined)
    expect(change?.toModel).toBe('new-model')
    await finishContinue(chat, 30_000)
    await eventually(async () =>
      expect((await chat.current.handoff(mail))?.handedOverAt).toBeDefined()
    )
  }
)

/** Completes the one automatic continue a pick sends before the reset. */
async function finishContinue(chat: Awaited<ReturnType<typeof manualPickChat>>, offset: number) {
  const id = await sentContinue(chat, offset)
  await completeTurn(chat.current, await chat.journal(), chat.fence, id, NOW + offset, 'continued')
}

async function sentContinue(chat: Awaited<ReturnType<typeof manualPickChat>>, offset: number) {
  let id = ''
  await eventually(async () => {
    const continues = await chat.pass(offset, null)
    expect(continues).toHaveLength(1)
    id = continues[0]!.clientMessageId
    expect((await chat.current.submission(id))?.handedOverAt).toBeDefined()
  })
  return id
}

it.each([SESSION, 'bot-group-member-draft'])(
  'continues once after a model pick, then sends the queue in its own order (%s)',
  async (sessionId) => {
    const chat = await manualPickChat({
      sessionId,
      reset: NOW + 60_000,
      read: true,
      model: 'old-model'
    })
    const deps: UsageLimitSweepDeps = Reflect.get(chat.host.usageLimitContinue, 'deps')
    const send = vi.spyOn(deps, 'send')
    const journal = await chat.journal()
    await journal.queuedMessages.insert({ messageId: 'draft', body: hostTestMessage('my draft') })
    const mail = await chat.queueAgent('run on the new model', mailNotice())
    await chat.switchModel('new-model', 5_000, true)
    await finishContinue(chat, 10_000)

    await eventually(async () =>
      expect((await chat.current.handoff('draft'))?.handedOverAt).toBeDefined()
    )
    expect(await chat.current.handoff(mail)).toBeUndefined()
    const draftId = await chat.current.handoffId('draft')
    await completeTurn(chat.current, journal, chat.fence, draftId, NOW + 11_000, 'draft')
    await eventually(async () =>
      expect((await chat.current.handoff(mail))?.handedOverAt).toBeDefined()
    )
    const mailId = await chat.current.handoffId(mail)
    await completeTurn(chat.current, journal, chat.fence, mailId, NOW + 12_000, 'mail')
    for (const offset of [100_000, 200_000, 400_000]) {
      await chat.pass(offset, reading(0, NOW + offset))
    }
    expect(await journal.queuedMessages.pauses()).toEqual([])
    expect(send).toHaveBeenCalledTimes(1)
  }
)

it.each(['limited again', 'refused by the host'] as const)(
  'does not try a picked model twice before the reset (%s)',
  async (outcome) => {
    const chat = await manualPickChat({ reset: NOW + 3_600_000, read: true, model: 'old-model' })
    const deps: UsageLimitSweepDeps = Reflect.get(chat.host.usageLimitContinue, 'deps')
    const send = vi.spyOn(deps, 'send')
    if (outcome === 'refused by the host') {
      send.mockRejectedValue(new AgentSessionPreDispatchError('not started'))
    }
    const mail = await chat.queueAgent('wait for the reset', mailNotice())
    await chat.switchModel('new-model', 5_000)
    if (outcome === 'limited again') {
      const id = await sentContinue(chat, 10_000)
      const again = {
        fence: chat.fence(),
        name: 'limited-again',
        at: NOW + 11_000,
        userItemId: agentJournalSubmissionKey(id)
      }
      await appendRunningTurn(await chat.journal(), again)
      await chat.current.settleAccepted(id, 'limited-again')
      await appendUsageLimitedTurn(await chat.journal(), { ...again, resetsAt: NOW + 3_600_000 })
      await chat.switchModel('second-model', 50_000)
    }
    for (const offset of [100_000, 1_000_000, 3_000_000]) {
      await chat.pass(offset, null)
    }
    expect(send).toHaveBeenCalledTimes(1)
    expect(await chat.host.readUsageLimitContinue(SESSION)).toMatchObject({ state: 'scheduled' })
    expect(await chat.current.handoff(mail)).toBeUndefined()
  }
)

const WHOLE_ACCOUNT_LIMITS = [
  { limit: 'the whole week', window: 'weekly', spent: null },
  { limit: 'an unnamed window on a spent account', window: undefined, spent: 100 }
] as const

it.each(WHOLE_ACCOUNT_LIMITS)(
  'waits for the reset after a model pick when the limit is $limit',
  async (limited) => {
    const reset = NOW + 3_600_000
    const chat = await manualPickChat({
      reset,
      read: true,
      model: 'old-model',
      window: limited.window
    })
    const deps: UsageLimitSweepDeps = Reflect.get(chat.host.usageLimitContinue, 'deps')
    const send = vi.spyOn(deps, 'send')
    const mail = await chat.queueAgent('wait for the reset', mailNotice())
    const usage = (offset: number) =>
      limited.spent === null ? null : reading(limited.spent, NOW + offset, reset)
    await chat.pass(1_000, usage(1_000))
    await chat.switchModel('new-model', 5_000)
    for (const offset of [100_000, 1_000_000, 3_000_000]) {
      await chat.pass(offset, usage(offset))
    }
    expect(send).not.toHaveBeenCalled()
    expect(await chat.current.handoff(mail)).toBeUndefined()

    await eventually(async () => {
      await chat.pass(3_700_000, reading(0, NOW + 3_700_000, reset + 604_800_000))
      expect(send).toHaveBeenCalledTimes(1)
    })
  }
)

it.each(WHOLE_ACCOUNT_LIMITS)(
  'keeps a task brief until the reset after a model pick when no continue comes and the limit is $limit',
  async ({ window, spent }) => {
    const reset = NOW + 3_600_000
    const chat = await manualPickChat({
      reset,
      read: true,
      model: 'old-model',
      continueOn: false,
      window
    })
    const brief = await chat.queueAgent('wait for the reset', taskBrief())
    const usage = (offset: number) => (spent === null ? null : reading(spent, NOW + offset, reset))
    await chat.pass(1_000, usage(1_000))
    await chat.switchModel('new-model', 5_000)
    for (const offset of [10_000, 20_000, 1_000_000, 3_000_000]) {
      await chat.pass(offset, usage(offset))
      expect((await chat.journal()).queuedMessages.releasedMailTurn).toBeUndefined()
      expect(await chat.current.handoff(brief)).toBeUndefined()
    }

    await eventually(async () => {
      await chat.pass(3_700_000, reading(0, NOW + 3_700_000, reset + 604_800_000))
      expect((await chat.current.handoff(brief))?.handedOverAt).toBeDefined()
    })
  }
)

it('releases held mail after a model pick when the continue was cancelled', async () => {
  const chat = await manualPickChat({ read: true, model: 'old-model' })
  const mail = await chat.queueAgent('run on the new model', mailNotice())
  const cut = (await (await chat.journal()).reads.usageLimitCut())!
  await chat.host.usageLimitContinue.cancel({
    sessionId: SESSION,
    turnItemId: cut.turnItemId,
    resetsAt: cut.resetsAt!
  })
  await chat.pass(5_000, null)
  expect(await chat.current.handoff(mail)).toBeUndefined()
  await chat.switchModel('new-model', 10_000)
  await eventually(async () => {
    expect(await chat.pass(20_000, null)).toEqual([])
    expect((await chat.current.handoff(mail))?.handedOverAt).toBeDefined()
  })
})

it('keeps group mail queued across a model switch until an unconfirmed continue settles', async () => {
  const sessionId = 'bot-group-member-ambiguous-switch'
  const chat = await manualPickChat({
    sessionId,
    reset: NOW + 60_000,
    read: true,
    model: 'old-model'
  })
  const deps: UsageLimitSweepDeps = Reflect.get(chat.host.usageLimitContinue, 'deps')
  const send = vi.spyOn(deps, 'send').mockRejectedValueOnce(new Error('reply lost'))
  const told = vi.fn((id?: string) => chat.host.readUsageLimitContinue(id!))
  chat.host.usageLimitContinue.onDispositionChange(told)
  const mail = await chat.queueAgent('wait for the continue', mailNotice())
  await eventually(async () => {
    await chat.pass(100_000, reading(0, NOW + 100_000))
    expect(send).toHaveBeenCalledTimes(1)
  })
  await expect(told.mock.results.at(-1)?.value).resolves.toMatchObject({ state: 'failed' })
  await chat.pass(102_000, reading(0, NOW + 102_000))
  expect((await chat.journal()).queuedMessages.releasedMailTurn).toBeUndefined()
  expect(await chat.current.handoff(mail)).toBeUndefined()
  await chat.switchModel('new-model', 105_000)
  await chat.pass(130_000, null)
  expect((await chat.journal()).queuedMessages.releasedMailTurn).toBeUndefined()
  expect(await chat.current.handoff(mail)).toBeUndefined()
  expect(send).toHaveBeenCalledTimes(1)
})

it("keeps the hold when the chat's model changes without a person's pick", async () => {
  const sessionId = 'bot-group-member-unpicked'
  const chat = await manualPickChat({ sessionId, read: true, model: 'old-model' })
  const mail = await chat.queueAgent('wait for the reset', mailNotice())
  const stillHeld = async (offset: number) => {
    await chat.pass(offset, null)
    expect(await chat.host.readUsageLimitContinue(sessionId)).toMatchObject({ state: 'scheduled' })
    expect(await chat.current.handoff(mail)).toBeUndefined()
  }

  await chat.current.store.replaceSessionOptions({
    sessionId,
    fence: chat.fence(),
    options: { model: 'reported-model' },
    now: NOW + 1_000
  })
  await stillHeld(5_000)

  const origins = [
    { via: 'cli', by: { kind: 'session', sessionId: 'another-agent' } },
    { via: 'cli' },
    {}
  ] as const
  for (const [index, origin] of origins.entries()) {
    const at = 10_000 * (index + 1)
    await switchUsageLimitedChatModel(chat.current, sessionId, `model-${index}`, NOW + at, origin)
    await stillHeld(at + 5_000)
  }
  expect(await chat.hostContinues()).toEqual([])
})

const MINUTE = 60_000

it.each([SESSION, 'bot-group-member-scout'])(
  'tries mail held by a limit that names no reset once per wait, one card at a time (%s)',
  async (sessionId) => {
    const { current, fence, journal, queueAgent, pass } = await manualPickChat({
      sessionId,
      reset: null,
      read: true
    })
    // Mail an agent takes mid-answer joins the try; this agent takes it only after the answer.
    current.adapter.steeringMode = () => 'queue'
    const at = (minutes: number) =>
      pass(minutes * MINUTE, reading(0, NOW + minutes * MINUTE, NOW + 10_080 * MINUTE))
    const first = await queueAgent('first', mailNotice())
    const second = await queueAgent('second', mailNotice())
    const sent = async (card: string) => (await current.handoff(card))?.handedOverAt !== undefined
    const passes = async (from: number) => {
      for (const minutes of [0, 5, 9]) {
        expect(await at(from + minutes)).toEqual([])
        const { queuedMessages, reads } = await journal()
        const limit = (await reads.usageLimitCut())!.turnItemId
        expect(queuedMessages.releasedMailTurn).not.toBe(limit)
      }
    }

    await passes(0)
    expect([await sent(first), await sent(second)]).toEqual([false, false])
    await eventually(async () => {
      await at(11)
      expect(await sent(first)).toBe(true)
    })
    expect(await sent(second)).toBe(false)

    const id = await current.handoffId(first)
    const stillOut = {
      fence: fence(),
      name: 'still-out',
      at: NOW + 11 * MINUTE,
      userItemId: agentJournalSubmissionKey(id)
    }
    // As agents report it: the answer runs before its message is accepted, so the chat is never idle.
    await appendRunningTurn(await journal(), stillOut)
    await current.settleAccepted(id, 'still-out')
    await appendUsageLimitedTurn(await journal(), { ...stillOut, resetsAt: null })
    await passes(11)
    expect(await sent(second)).toBe(false)
    await eventually(async () => {
      await at(22)
      expect(await sent(second)).toBe(true)
    })
  }
)

it('continues the stopped turn before its mail when switching moves a limit that names no reset', async () => {
  const { current, fence, journal, pickB, queueAgent, ready, pass } = await manualPickChat({
    reset: null,
    switchingOn: true
  })
  const mail = await queueAgent('check the build', mailNotice())
  await pickB(1_000, false)
  await pass(1_000, reading(0, NOW + 1_000))
  const continued = await pass(20_000, reading(0, NOW + 20_000))
  expect(continued).toHaveLength(1)
  await ready()
  await pass(15 * MINUTE, reading(0, NOW + 15 * MINUTE))
  expect(await current.handoff(mail)).toBeUndefined()

  const id = continued[0]!.clientMessageId
  await eventually(async () => expect((await current.submission(id))?.handedOverAt).toBeDefined())
  await completeTurn(current, await journal(), fence, id, NOW + 15 * MINUTE, 'continued')
  await eventually(async () => expect((await current.handoff(mail))?.handedOverAt).toBeDefined())
})

it('releases mail when Orca first looks more than a day after the reset', async () => {
  const { current, queueAgent, pass } = await manualPickChat()
  const mail = await queueAgent('check the build', mailNotice())
  const day = 24 * 60 * MINUTE
  let minute = 69
  await eventually(async () => {
    expect(await pass(day + ++minute * MINUTE, null)).toEqual([])
    expect((await current.handoff(mail))?.handedOverAt).toBeDefined()
  })
})

/** Starting the agent takes the release back until the next pass, so one pass is not enough. */
async function goesOut(
  { current, pass }: Awaited<ReturnType<typeof manualPickChat>>,
  mail: string,
  minute: number,
  next: ProviderRateLimits | null = null
) {
  await eventually(async () => {
    await pass(minute * MINUTE, next)
    expect((await current.handoff(mail))?.handedOverAt).toBeDefined()
  })
}

const switchAdapter = (over: Partial<AutomaticSwitchAdapter>): AutomaticSwitchAdapter => ({
  provider: 'codex',
  label: 'Codex',
  after: () => 0,
  idle: () => true,
  stateKey: () => 'v0',
  switch: async () => undefined,
  ...over
})

it.each([SESSION, 'bot-group-member-scout'])(
  'keeps mail while a recent reading is spent, and sends it once that reading is old (%s)',
  async (sessionId) => {
    const chat = await manualPickChat({ sessionId, reset: null, read: true })
    const mail = await chat.queueAgent('check the build', mailNotice())
    const spent = reading(100, NOW + 5 * MINUTE, NOW + 10_080 * MINUTE)
    for (const minute of [5, 11, 20, 34]) {
      await chat.pass(minute * MINUTE, spent)
      expect(await chat.current.handoff(mail)).toBeUndefined()
    }
    await goesOut(chat, mail, 36, spent)
  }
)

const OLD = 25 * 60
const spentWithNoReset = (at: number): ProviderRateLimits => ({
  ...reading(100, at),
  weekly: { usedPercent: 100, windowMinutes: 10_080, resetsAt: null, resetDescription: null }
})

/** A limit that names no reset, and one that ended over a day ago with the continue switched off. */
const GIVEN_UP = [
  { limit: 'no reset', reset: null, continueOn: true, end: 0 },
  { limit: 'over a day old', reset: NOW + 60 * MINUTE, continueOn: false, end: OLD }
]

it.each(
  GIVEN_UP.flatMap((limit) =>
    [SESSION, 'bot-group-member-scout'].flatMap((sessionId) =>
      (['asleep', 'spent', 'other account back later', 'switch under way'] as const).map(
        (wait) => ({ ...limit, sessionId, wait })
      )
    )
  )
)(
  'keeps mail behind a limit with $limit while: $wait ($sessionId)',
  async ({ reset, continueOn, end, sessionId, wait }) => {
    const chat = await manualPickChat({
      sessionId,
      reset,
      continueOn,
      switchingOn: true,
      read: true
    })
    const mail = await chat.queueAgent('check the build', mailNotice())
    let idle = wait !== 'switch under way'
    chat.waits.asleep = wait === 'asleep'
    chat.waits.otherBackAt = wait === 'other account back later' ? NOW + 9_999 * MINUTE : undefined
    chat.waits.adapter = switchAdapter({ idle: () => idle })
    for (const minute of [end + 11, end + 12, end + 13]) {
      const at = NOW + minute * MINUTE
      await chat.pass(minute * MINUTE, wait === 'spent' ? spentWithNoReset(at) : reading(0, at))
      expect((await chat.journal()).queuedMessages.releasedMailTurn).toBeUndefined()
      expect(await chat.current.handoff(mail)).toBeUndefined()
    }
    chat.waits.asleep = false
    chat.waits.otherBackAt = undefined
    idle = true
    await goesOut(chat, mail, end + 14, reading(0, NOW + (end + 14) * MINUTE))
  }
)

it('does not wait for another account in a chat that cannot switch', async () => {
  const chat = await manualPickChat({ reset: null, switchingOn: true })
  const mail = await chat.queueAgent('check the build', mailNotice())
  chat.waits.otherBackAt = NOW + 9_999 * MINUTE
  chat.waits.adapter = switchAdapter({})
  const { store } = chat.current
  const getRecord = store.getRecord.bind(store)
  vi.spyOn(store, 'getRecord').mockImplementation((id) => {
    const record = getRecord(id)
    return record && { ...record, location: { ...record.location, wslDistro: 'Ubuntu' } }
  })
  await chat.pass(11 * MINUTE, null)
  expect((await chat.journal()).queuedMessages.releasedMailTurn).toBeDefined()
  expect(mail).toBeDefined()
})

it.each([SESSION, 'bot-group-member-scout'])(
  'keeps the guards of an old limit after the chat moved accounts, as no continue comes (%s)',
  async (sessionId) => {
    const chat = await manualPickChat({ sessionId, switchingOn: true, read: true })
    const mail = await chat.queueAgent('check the build', mailNotice())
    await chat.pickB((OLD + 11) * MINUTE, false)
    chat.waits.asleep = true
    for (const minute of [OLD + 11, OLD + 12, OLD + 13]) {
      await chat.pass(minute * MINUTE, reading(0, NOW + minute * MINUTE))
      expect(await chat.current.handoff(mail)).toBeUndefined()
    }
    chat.waits.asleep = false
    await goesOut(chat, mail, OLD + 14, reading(0, NOW + (OLD + 14) * MINUTE))
    expect(await chat.hostContinues()).toEqual([])
  }
)

it('continues the stopped turn, not its mail, when the account switches in the pass that ends the wait', async () => {
  const chat = await manualPickChat({ reset: null, switchingOn: true, read: true })
  const mail = await chat.queueAgent('check the build', mailNotice())
  let switched = false
  chat.waits.adapter = switchAdapter({
    switch: async ({ cuts }) => {
      if (!switched) {
        switched = true
        await chat.pickB(11 * MINUTE, false)
      }
      return { ...cuts[0]!, movedTo: 'b', handled: cuts }
    }
  })
  for (const seconds of [0, 10, 20, 30]) {
    const at = 11 * MINUTE + seconds * 1_000
    await chat.pass(at, reading(0, NOW + at))
  }
  expect(switched).toBe(true)
  await eventually(async () => expect(await chat.hostContinues()).toHaveLength(1))
  expect(await chat.current.handoff(mail)).toBeUndefined()
})

it('keeps mail behind a limit that names no reset when the end of its turn is unknown', async () => {
  const chat = await manualPickChat({ reset: null, endUnknown: true })
  const mail = await chat.queueAgent('check the build', mailNotice())
  for (const minute of [0, 11, 60, 3_000]) {
    await chat.pass(minute * MINUTE, null)
    expect(await chat.current.handoff(mail)).toBeUndefined()
  }
})

it('takes a release back at once when the account changes before mail is sent', async () => {
  const chat = await manualPickChat({ reset: null, switchingOn: true, read: true })
  await chat.pass(11 * MINUTE, reading(0, NOW + 11 * MINUTE))
  const { queuedMessages } = await chat.journal()
  expect(queuedMessages.releasedMailTurn).toBeDefined()
  await chat.pickB(11 * MINUTE, false)
  expect(queuedMessages.releasedMailTurn).toBeUndefined()
})

it('takes its turn among due chats by when its own turn ended', async () => {
  const chat = await manualPickChat({ reset: null })
  await chat.queueAgent('check the build', mailNotice())
  const deps: UsageLimitSweepDeps = Reflect.get(chat.host.usageLimitContinue, 'deps')
  const hold = vi.spyOn(deps, 'updateMailHold')
  await chat.pass(11 * MINUTE, null)
  expect(hold.mock.results[0]?.value).toMatchObject({ resetsAt: NOW })
})

it.each([
  ['session', 3_600_000, 1],
  ['session', 10_000, 0],
  ['weeklyModel', 3_600_000, 0]
] as const)(
  'moves a chat with a working subagent only while its whole account is spent (%s, resets in %i ms)',
  async (window, resetsIn, offered) => {
    const chat = await manualPickChat({ window, reset: NOW + resetsIn })
    const open = (kind: 'agent' | 'command') =>
      chat.host.publishChildWorkEvidence(SESSION, [
        {
          type: 'live',
          observedAt: NOW,
          child: {
            handle: { idKind: 'task_id', id: kind },
            kind,
            residency: 'background',
            state: 'working',
            stoppable: true
          }
        }
      ])
    const expectOffered = async (count: number) => {
      for (const switchingOn of [false, true]) {
        chat.setSwitchingOn(switchingOn)
        await eventually(async () =>
          expect(
            await chat.host.usageLimitContinue.selected.list('codex', NOW + 1_000, () => true)
          ).toHaveLength(count)
        )
      }
    }
    open('agent')
    await chat.pickB(1_000, true, true)
    await chat.pass(20_000, reading(0, NOW + 20_000))
    await expectOffered(offered)
    open('command')
    await expectOffered(0)
  }
)
