import { expect, it, onTestFinished } from 'vitest'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import {
  agentJournalItemKey,
  agentJournalSubmissionKey
} from '../../../../../shared/agent-session/journal/agent-session-journal-item-key'
import { agentSessionFailureFact } from '../../../../../shared/agent-session/failures/agent-session-failure'
import { agentSessionFailureWords } from '../../../../../shared/agent-session/failures/agent-session-failure-words'
import { AGENT_JOURNAL_THREAD_SCOPE } from '../../../../../shared/agent-session/journal/agent-session-journal-types'
import type { ProviderRateLimits } from '../../../../../shared/agent-usage/rate-limits/rate-limit-types'
import { usageLimitAccountSources } from '../../../../runtime/agent-session/installation/usage-limit-account-usage'
import { usageLimitRefusal } from '../../delivery/structured-agent-session-queued-gate'
import {
  HOST_TEST_NOW as NOW,
  HOST_TEST_SESSION as SESSION,
  HOST_TEST_THREAD as THREAD,
  hostTestMessage
} from './structured-agent-session-host-test-data.test-fixture'
import {
  createQueuedMessageTestRig,
  type QueuedMessageTestRig
} from './structured-agent-session-queued-message-rig.test-fixture'
import {
  eventually,
  type RigSendOptions
} from './structured-agent-session-queued-message-rig-provider.test-fixture'
import { appendUsageLimitedTurn } from './structured-agent-session-usage-limited-turn.test-fixture'
import {
  LIMITED,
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

async function completeTurn(
  current: QueuedMessageTestRig,
  journal: Awaited<ReturnType<QueuedMessageTestRig['host']['conversation']>>['journal'],
  fence: () => number,
  id: string,
  at: number,
  turnId: string
) {
  await current.settleAccepted(id, turnId)
  await journal.appendItem(
    { provider: 'codex', threadId: THREAD, turnId, ordinal: 0 },
    {
      kind: 'turn',
      turnId,
      userItemId: agentJournalSubmissionKey(id),
      state: 'completed',
      outcome: 'success',
      startedAt: at,
      completedAt: at
    },
    { fence: fence(), turnScope: AGENT_JOURNAL_THREAD_SCOPE }
  )
}

async function manualPickChat({
  sessionId = SESSION,
  reset = NOW + 3_600_000,
  switchingOn = false
}: {
  sessionId?: string
  reset?: number | null
  switchingOn?: boolean
} = {}) {
  let clock = NOW
  let selected = 'a'
  let floor = 0
  let autoSwitch = switchingOn
  let homePath = join(tmpdir(), 'orca-manual-pick-fixture', 'a')
  const nextHome = join(tmpdir(), 'orca-manual-pick-fixture', 'b')
  let readingSource: { home: string; provenance: string } | null = null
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
      isEnabled: () => true,
      isAutomaticAccountSwitchingOn: () => autoSwitch,
      launchAccountId: () => selected,
      manualSwitchAt: () => floor,
      isWorkspaceAsleep: () => false,
      subscribe: () => () => {},
      ...sources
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
  const cutFence = fence()
  await appendUsageLimitedTurn(await journal(), { fence: cutFence, resetsAt: reset })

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
    pickB: async (offset: number) => {
      selected = 'b'
      homePath = nextHome
      floor = NOW + offset
      readingSource = { home: nextHome, provenance: 'fixture' }
      settings = {}
      await rest()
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
  const actions = queueActions({ current, fence, host, journal: j } as Parameters<
    typeof queueActions
  >[0])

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
