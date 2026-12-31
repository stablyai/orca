import { expect, it, onTestFinished, vi } from 'vitest'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import {
  agentJournalItemKey,
  agentJournalSubmissionKey
} from '#shared/agent-session/journal/agent-session-journal-item-key'
import { agentSessionFailureFact } from '#shared/agent-session/failures/agent-session-failure'
import type { AgentSessionUsageLimitWindow } from '#shared/agent-session/failures/agent-session-usage-limit'
import { agentSessionFailureWords } from '#shared/agent-session/failures/agent-session-failure-words'
import { AGENT_JOURNAL_THREAD_SCOPE } from '#shared/agent-session/journal/agent-session-journal-types'
import type { ProviderRateLimits } from '#shared/agent-usage/rate-limits/rate-limit-types'
import type { AutomaticSwitchAdapter } from '../../../../providers/accounts/automatic-switch-adapter'
import type { UsageLimitSweepDeps } from '../../recovery/structured-agent-session-host-background'
import { usageLimitAccountSources } from '../../../../runtime/agent-session/installation/usage-limit-account-usage'
import { usageLimitRefusal } from '../../delivery/structured-agent-session-queued-gate'
import {
  HOST_TEST_NOW as NOW,
  HOST_TEST_SESSION as SESSION,
  hostTestMessage
} from './structured-agent-session-host-test-data.test-fixture'
import { createQueuedMessageTestRig } from './structured-agent-session-queued-message-rig.test-fixture'
import {
  eventually,
  type RigSendOptions
} from './structured-agent-session-queued-message-rig-provider.test-fixture'
import {
  appendRunningTurn,
  appendUsageLimitedTurn
} from './structured-agent-session-usage-limited-turn.test-fixture'
import {
  LIMITED,
  completeTurn,
  pickComposerModel,
  flushModelDivider,
  seedUsageLimitedChat,
  switchUsageLimitedChatModel,
  publishedQueue,
  queueActions,
  reading
} from './structured-agent-session-usage-limit-relaunched-chat.test-fixture'

function mailNotice(): RigSendOptions {
  return {
    internal: true,
    from: {
      kind: 'agent',
      senders: [],
      orchestration: { message: 'mail-notice', mailbox: 'fixture', dispatchId: null, messages: [] }
    }
  }
}

function taskBrief(dispatchId = 'dispatch'): RigSendOptions {
  return {
    internal: true,
    from: {
      kind: 'agent',
      senders: [],
      orchestration: { message: 'task', runId: 'run', taskId: 'task', dispatchId }
    }
  }
}

async function manualPickChat({
  sessionId = SESSION,
  reset = NOW + 3_600_000,
  switchingOn = false,
  read = false,
  continueOn = true,
  endUnknown = false,
  model,
  window
}: {
  window?: AgentSessionUsageLimitWindow
  continueOn?: boolean
  endUnknown?: boolean
  /** The chat's own account has usage readings from the start. */
  read?: boolean
  sessionId?: string
  reset?: number | null
  switchingOn?: boolean
  model?: string | null
} = {}) {
  let clock = NOW
  let selected = 'a'
  let floor = 0
  const waits: { asleep: boolean; otherBackAt?: number; adapter?: AutomaticSwitchAdapter } = {
    asleep: false
  }
  let autoSwitch = switchingOn
  let homePath = join(tmpdir(), 'orca-manual-pick-fixture', 'a')
  const nextHome = join(tmpdir(), 'orca-manual-pick-fixture', 'b')
  let readingSource: { home: string; provenance: string } | null = read
    ? { home: homePath, provenance: 'fixture' }
    : null
  let settings = {}
  let limits: ProviderRateLimits | null = null
  const accountHome = () => ({ variable: 'CODEX_HOME' as const, path: homePath })
  const sources = usageLimitAccountSources({
    rateLimits: () => ({
      usageReadingAccount: () => (limits ? readingSource : null),
      usageReading: () => limits,
      requestUsageReading: () => true
    }),
    settings: () => settings,
    shellEnvironment: async () => ({}),
    shellEnvironmentRevision: () => 1,
    claudeLaunchEnv: () => ({}),
    processEnvironment: {}
  })
  const current = await createQueuedMessageTestRig({
    sessionId,
    now: () => clock,
    restartable: true,
    accountKey: () => selected,
    acquiredAccountHome: accountHome,
    attach: { accountHome: accountHome() },
    hostDeps: { launchAccountHome: async () => accountHome() },
    usageLimitAutoContinue: {
      isEnabled: () => continueOn,
      isAutomaticAccountSwitchingOn: () => autoSwitch,
      isAccountSwitchingEnabled: () => autoSwitch,
      launchAccountId: () => selected,
      manualSwitchAt: () => floor,
      isWorkspaceAsleep: () => waits.asleep,
      subscribe: () => () => {},
      ...sources,
      earliestSwitchResetAt: () => waits.otherBackAt,
      get automaticSwitchAdapters() {
        return waits.adapter && new Map([[waits.adapter.provider, waits.adapter]])
      }
    }
  })
  onTestFinished(() => current.dispose())
  const ready = () =>
    eventually(() =>
      expect(current.host.collaboratorsForTests().sessions.get(sessionId)?.child?.phase).toBe(
        'ready'
      )
    )
  await ready()
  await current.store.setSessionTabVisibility(sessionId, true)
  const journal = () => current.host.conversation(sessionId).then((s) => s.journal)
  const fence = () => current.store.getRecord(sessionId)!.lease.runtimeFence
  await seedUsageLimitedChat(current, sessionId, { model, reset, endUnknown, window })

  const queueAgent = async (text: string, options: RigSendOptions): Promise<string> => {
    const sent = await current.send(text, 'queue-if-active', { ...options, sessionId }).result
    if (!sent.ok || !('queued' in sent.value)) {
      throw new Error(`Expected ${text} to queue behind the limited turn`)
    }
    return sent.value.queued.messageId
  }

  const rest = () => {
    const { lifetime } = current.host.collaboratorsForTests()
    return current.host.serialize(sessionId, () =>
      lifetime.stopAgent(sessionId, { cause: 'evict', resting: true })
    )
  }

  const hostContinues = async () =>
    ((await (await journal()).reads.pendingSubmissions()) ?? []).filter(
      ({ origin, queuedMessageId }) => origin === 'host' && !queuedMessageId
    )

  return {
    current,
    host: current.host,
    fence,
    journal,
    queueAgent,
    ready,
    rest,
    hostContinues,
    waits,
    pickB: async (offset: number, manual = true, keepAgent = false) => {
      selected = 'b'
      homePath = nextHome
      floor = manual ? NOW + offset : 0
      readingSource = { home: nextHome, provenance: 'fixture' }
      settings = {}
      if (!keepAgent) {
        await rest()
      }
    },
    setSwitchingOn: (next: boolean) => {
      autoSwitch = next
      settings = {}
    },
    pass: async (offset: number, next: ProviderRateLimits | null) => {
      clock = NOW + offset
      limits = next
      await current.host.usageLimitContinue.tick()
      return hostContinues()
    },
    switchModel: async (nextModel: string, offset: number, composer = false) => {
      clock = NOW + offset
      const pick = composer ? pickComposerModel : switchUsageLimitedChatModel
      await pick(current, sessionId, nextModel, clock)
    }
  }
}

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
  'releases the limit hold and its mail once the chat switches models (%s)',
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
      await chat.switchModel('other-model', 5_000, composer)
      await flushModelDivider(chat.current, sessionId, NOW + 5_001)
      expect(await chat.host.readUsageLimitContinue(sessionId)).toBeUndefined()
      await chat.switchModel(reported, 10_000, composer)
      await flushModelDivider(chat.current, sessionId, NOW + 10_001)
      expect(await chat.host.readUsageLimitContinue(sessionId)).toMatchObject({
        state: 'scheduled'
      })
    }
    const mail = await chat.queueAgent('run on the new model', mailNotice())

    await chat.switchModel('new-model', 20_000, composer)
    const record = chat.current.store.getRecord(sessionId)
    const change = composer ? record?.lastModelPick : record?.pendingModelChange
    expect(change?.fromModel).toBe(reported ?? model ?? undefined)
    expect(change?.toModel).toBe('new-model')
    expect(await chat.current.host.readUsageLimitContinue(sessionId)).toBeUndefined()
    expect(await chat.pass(30_000, null)).toEqual([])
    await eventually(async () => {
      await chat.pass(30_000, null)
      expect((await chat.current.handoff(mail))?.handedOverAt).toBeDefined()
    })
    expect(await chat.hostContinues()).toEqual([])
  }
)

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
  const mail = await chat.queueAgent('wait for the continue', mailNotice())
  await eventually(async () => {
    await chat.pass(100_000, reading(0, NOW + 100_000))
    expect(send).toHaveBeenCalledTimes(1)
  })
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

  await switchUsageLimitedChatModel(chat.current, sessionId, 'agent-model', NOW + 6_000, {
    kind: 'session',
    sessionId: 'another-agent'
  })
  await stillHeld(10_000)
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
