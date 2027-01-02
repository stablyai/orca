import { usageLimitContinueMutation } from '../../recovery/structured-agent-session-usage-limit-continue-message'
import {
  agentJournalItemKey,
  agentJournalSubmissionKey
} from '#shared/agent-session/journal/agent-session-journal-item-key'
import { AGENT_JOURNAL_THREAD_SCOPE } from '#shared/agent-session/journal/agent-session-journal-types'
import { afterEach, expect, it } from 'vitest'
import { agentSessionFailureFact } from '#shared/agent-session/failures/agent-session-failure'
import { agentSessionFailureWords } from '#shared/agent-session/failures/agent-session-failure-words'
import {
  NATIVE_CHAT_USAGE_LIMIT_CONTINUE_MESSAGE,
  usageLimitStopWithdrawal
} from '#shared/native-chat/transcript/continuation/native-chat-usage-limit-cut'
import {
  agentSessionMessagePayload,
  agentSessionSendBodyFingerprint
} from '#shared/agent-session/requests/structured-agent-session-send-mutation'
import {
  HOST_TEST_NOW as NOW,
  HOST_TEST_SESSION as SESSION,
  hostTestMessage,
  hostTestOperationId
} from './structured-agent-session-host-test-data.test-fixture'
import {
  createQueuedMessageTestRig,
  QUEUED_RIG_CALLER,
  type QueuedMessageTestRig
} from './structured-agent-session-queued-message-rig.test-fixture'
import { eventually } from './structured-agent-session-queued-message-rig-provider.test-fixture'
import { appendUsageLimitedTurn } from './structured-agent-session-usage-limited-turn.test-fixture'
import { reading } from './structured-agent-session-usage-limit-relaunched-chat.test-fixture'

const RESET = NOW + 60_000
let rig: QueuedMessageTestRig | undefined
afterEach(async () => rig?.dispose())

/** An automatic Continue is saved within its sweep, before any agent start a test would have to wait for. */
const savedContinues = async ({ host }: QueuedMessageTestRig) =>
  (await (await host.conversation(SESSION)).journal.reads.pendingSubmissions()).filter(
    ({ origin }) => origin === 'host'
  )

/** A visible chat stopped by a usage limit whose reset has passed, with auto-continue on. The card
 *  then offers Continue and "Don't auto-continue" together while the sweep is due too. */
async function dueChat(resetsAt: number | null = RESET) {
  rig = await createQueuedMessageTestRig({
    restartable: true,
    now: () => RESET + 20_000,
    usageLimitAutoContinue: {
      isEnabled: () => true,
      isWorkspaceAsleep: () => false,
      subscribe: () => () => {}
    }
  })
  const current = rig
  const { host, store } = current
  await eventually(() =>
    expect(host.collaboratorsForTests().sessions.get(SESSION)?.child?.phase).toBe('ready')
  )
  await store.setSessionTabVisibility(SESSION, true)
  const { journal } = await host.conversation(SESSION)
  const fence = store.getRecord(SESSION)!.lease.runtimeFence
  await appendUsageLimitedTurn(journal, { fence, resetsAt })
  const cut = (await journal.reads.usageLimitCut())!
  if (resetsAt !== null) {
    // Past the reset and the sweep's grace after it.
    expect(await host.readUsageLimitContinue(SESSION)).toMatchObject({ state: 'scheduled' })
  }
  return {
    host,
    store,
    journal,
    fence,
    cut,
    continuations: async () =>
      (await journal.reads.pendingSubmissions()).map(({ origin }) => origin),
    // As the card's Continue sends it: the continue message, naming the cut's turn.
    clickContinue: () => {
      const body = hostTestMessage(NATIVE_CHAT_USAGE_LIMIT_CONTINUE_MESSAGE)
      const fields = {
        body: agentSessionMessagePayload(body),
        usageLimitContinuationOfTurnItemId: cut.turnItemId
      }
      return host.send(QUEUED_RIG_CALLER, {
        envelope: current.envelope(fields, 'agentSession.send', hostTestOperationId()),
        ...fields,
        body,
        userSend: true
      })
    },
    clickCancel: () =>
      host.usageLimitContinue.cancel({
        sessionId: SESSION,
        turnItemId: cut.turnItemId,
        resetsAt: RESET
      }),
    /** Runs `during` once, as the journal begins admitting the first continuation from `origin`. */
    whileAdmitting: (origin: 'client' | 'host', during: (clientMessageId: string) => void) => {
      const write = journal.write.bind(journal)
      let fired = false
      journal.write = async (operation, prepare) => {
        if (
          !fired &&
          operation.kind === 'send-admission' &&
          operation.continuationOfTurnItemId !== undefined &&
          operation.input.origin === origin
        ) {
          fired = true
          during(operation.input.clientMessageId)
        }
        return write(operation, prepare)
      }
      return () => fired
    }
  }
}

it('continues once when Continue and cancel land while the sweep continues the chat', async () => {
  const { host, continuations, clickContinue, clickCancel, whileAdmitting } = await dueChat()
  let clicks: Promise<unknown>[] = []
  const fired = whileAdmitting('host', () => {
    clicks = [clickContinue(), clickCancel()]
  })
  await host.usageLimitContinue.tick()
  expect(fired()).toBe(true)
  const [sent, cancelled] = await Promise.allSettled(clicks)
  // The sweep's continue was admitted first: the person's Continue is refused as superseded, not
  // sent a second time, and the cancel settles without error.
  expect(sent).toMatchObject({
    status: 'fulfilled',
    value: { ok: false, refusal: { details: { reason: 'continuationSuperseded' } } }
  })
  expect(cancelled).toMatchObject({ status: 'fulfilled' })
  expect(await continuations()).toEqual(['host'])
  await host.usageLimitContinue.tick()
  expect(await continuations()).toEqual(['host'])
})

it('still continues by the person when cancel lands first and the sweep races the Continue', async () => {
  const { host, continuations, clickContinue, clickCancel, whileAdmitting } = await dueChat()
  let sweep: Promise<void> = Promise.resolve()
  const fired = whileAdmitting('client', () => {
    sweep = host.usageLimitContinue.tick()
  })
  const [cancelled, sent] = await Promise.allSettled([clickCancel(), clickContinue()])
  await sweep
  expect(fired()).toBe(true)
  expect(cancelled).toMatchObject({ status: 'fulfilled' })
  // The cancel stops only the automatic continue, never the person's own.
  expect(sent).toMatchObject({ status: 'fulfilled', value: { ok: true } })
  expect(await continuations()).toEqual(['client'])
  await host.usageLimitContinue.tick()
  expect(await continuations()).toEqual(['client'])
})

it('sends nothing when Stop recorded reset 0 before the reset time filled in', async () => {
  const { host, store, journal, fence, cut, continuations } = await dueChat(null)
  const withdrawal = usageLimitStopWithdrawal(cut)
  expect(withdrawal).toEqual({ turnItemId: cut.turnItemId, resetsAt: 0 })
  await store.cancelUsageLimitContinue(SESSION, withdrawal!)
  const fact = agentSessionFailureFact('usageLimitReached', { usageLimit: { resetsAt: RESET } })
  await journal.appendItem(
    { provider: 'orca', clientMessageId: 'usage-limited-limit' },
    { kind: 'status', ...agentSessionFailureWords(fact, { surface: 'row' }) },
    { fence, turnScope: { kind: 'turn', turnItemId: cut.turnItemId } }
  )
  expect(await host.readUsageLimitContinue(SESSION)).toMatchObject({ state: 'cancelled' })
  expect(await host.usageLimitContinue.disposition(SESSION, cut.turnItemId)).toBe('ended')
  await host.usageLimitContinue.tick()
  expect(await continuations()).toEqual([])
})

it('cancels through usageLimitContinue.cancel with reset 0 before the reset time fills in', async () => {
  const { host, journal, fence, cut, continuations } = await dueChat(null)
  await host.usageLimitContinue.cancel({
    sessionId: SESSION,
    turnItemId: cut.turnItemId,
    resetsAt: 0
  })
  const fact = agentSessionFailureFact('usageLimitReached', { usageLimit: { resetsAt: RESET } })
  await journal.appendItem(
    { provider: 'orca', clientMessageId: 'usage-limited-limit' },
    { kind: 'status', ...agentSessionFailureWords(fact, { surface: 'row' }) },
    { fence, turnScope: { kind: 'turn', turnItemId: cut.turnItemId } }
  )
  expect(await host.readUsageLimitContinue(SESSION)).toMatchObject({ state: 'cancelled' })
  expect(await host.usageLimitContinue.disposition(SESSION, cut.turnItemId)).toBe('ended')
  await host.usageLimitContinue.tick()
  expect(await continuations()).toEqual([])
})

it.each([
  ['hostRestarted', 'refused'],
  ['hostRestarted', 'limited'],
  ['hostRestarted', 'signed out'],
  ['hostRestarted', 'long'],
  ['hostRestarted', 'short'],
  ['hostRestarted', 'report first'],
  ['hostRestarted', 'report last'],
  ['providerStartFailed', 'refused'],
  ['providerStartFailed', 'replacement exit'],
  ['restartFailed', 'refused'],
  ['hostStopped', 'refused'],
  ['hostFault', 'refused'],
  ['notSignedIn', 'closed'],
  ['cancelled', 'closed'],
  ['restartFailed', 'newer message']
] as const)('allows one reset retry only before handover: %s, %s', async (first, scenario) => {
  const { host, journal, cut, fence, whileAdmitting } = await dueChat()
  let sent = ''
  const report = () =>
    journal.appendLifecycleBatch({
      settlementId: 'report',
      fence,
      mutations: [
        {
          kind: 'item',
          itemId: 'report',
          turnScope: { kind: 'thread' },
          body: {
            kind: 'turn',
            turnId: 'report',
            userItemId: 'report',
            originCallIds: ['command'],
            state: 'completed',
            outcome: 'success',
            startedAt: RESET,
            completedAt: RESET
          }
        },
        {
          kind: 'item',
          itemId: 'result',
          turnScope: { kind: 'turn', turnItemId: 'report' },
          body: { kind: 'message', role: 'assistant', blocks: [{ type: 'text', text: 'Done' }] }
        }
      ]
    })
  if (scenario === 'report first') {
    await report()
  }
  const replaced = scenario === 'replacement exit'
  for (const retry of [false, true]) {
    const second = scenario === 'signed out' ? 'notSignedIn' : 'startFailed'
    const kind = retry && first === 'hostRestarted' ? second : first
    const { envelope, body } = await usageLimitContinueMutation({
      sessionId: SESSION,
      cut,
      stopsCommands: scenario === 'long',
      at: RESET,
      expectedRuntimeFence: fence
    })
    const clientMessageId = envelope.clientOperationId
    // Hold the chat lane while seeding a historical submission and its settlement so the live
    // delivery loop cannot wake on the transient pending row and race the test setup.
    const settled = await host.serialize(SESSION, async () => {
      // Watched while the lane is held: the host's own sweep can send the retry before the tick below.
      whileAdmitting('host', (id) => {
        sent = id
      })
      await journal.write({
        kind: 'submission',
        input: {
          clientMessageId,
          body,
          fence,
          origin: 'host',
          handoverRecorded: true,
          payloadFingerprint: agentSessionSendBodyFingerprint(SESSION, body)
        }
      })
      expect(await journal.reads.usageLimitSweepCut()).toBeNull()
      if (replaced) {
        await journal.resolveDispatch({
          clientMessageId,
          state: 'pending',
          fence,
          turnScope: { kind: 'thread' }
        })
      }
      if (retry && scenario === 'limited') {
        await rig!.settleAccepted(clientMessageId, 'retry')
        await appendUsageLimitedTurn(journal, {
          fence,
          name: 'retry',
          resetsAt: RESET + 60000,
          userItemId: agentJournalSubmissionKey(clientMessageId)
        })
        expect(await journal.reads.usageLimitSweepCut()).toMatchObject({ chain: 1 })
        return true
      }
      await journal.write({
        kind: 'dispatch',
        input: {
          clientMessageId,
          fence,
          state: 'rejected',
          ...agentSessionFailureWords(
            agentSessionFailureFact(kind, replaced ? { neverReachedAgent: true } : {}),
            { surface: 'rejection' }
          )
        }
      })
      return false
    })
    if (settled) {
      return
    }
    if (scenario === 'report first' || scenario === 'report last') {
      if (scenario === 'report last') {
        await report()
      }
      expect(await journal.reads.usageLimitSweepCut()).toEqual({ ...cut, retryUnsent: true })
      await host.usageLimitContinue.tick()
      await eventually(() => expect(rig!.dispatch.mock.calls).toHaveLength(1))
      const [{ clientMessageId: delivered }] = rig!.dispatch.mock.calls[0]!
      expect(delivered).not.toBe(clientMessageId)
      expect((await rig!.submission(delivered))?.handedOverAt).toBeDefined()
      await host.usageLimitContinue.tick()
      expect(rig!.dispatch.mock.calls).toHaveLength(1)
      expect(await journal.reads.usageLimitSweepCut()).toBeNull()
      return
    }
    if (scenario === 'long' || scenario === 'short') {
      const reopened = await journal.reads.usageLimitSweepCut()
      expect(reopened?.retryStoppedCommands).toBe(scenario === 'long' ? true : undefined)
      await host.usageLimitContinue.tick()
      await eventually(async () => {
        const retry = await journal.reads.item(agentJournalSubmissionKey(sent))
        expect(retry?.body).toMatchObject({ blocks: body.blocks })
      })
      return
    }
    if (scenario === 'newer message') {
      await journal.appendItem(
        { provider: 'orca', clientMessageId: 'newer' },
        hostTestMessage('Do something else'),
        { fence, turnScope: { kind: 'thread' } }
      )
      await report()
    }
    if (retry || (scenario !== 'refused' && scenario !== 'limited' && scenario !== 'signed out')) {
      expect(await journal.reads.usageLimitCut()).toBeNull()
      if (kind === 'notSignedIn') {
        expect(await journal.reads.usageLimitSweepCut()).toMatchObject({ signedOut: { fence } })
      } else {
        expect(await journal.reads.usageLimitSweepCut()).toBeNull()
      }
      return
    }
    expect(await journal.reads.usageLimitSweepCut()).toEqual({ ...cut, retryUnsent: true })
  }
})

it.each([
  ['with reset time', RESET],
  ['without reset time', null]
] as const)(
  'resolves an unsent host Continue past a failed onward Antigravity turn (%s)',
  async (_label, resetsAt) => {
    const { journal, fence } = await dueChat(resetsAt)
    const turnA = {
      provider: 'legacy' as const,
      agent: 'antigravity',
      sessionId: SESSION,
      recordId: 'agy-hop1'
    }
    const turnAId = agentJournalItemKey(turnA)
    await journal.appendItem(
      turnA,
      {
        kind: 'turn',
        turnId: 'agy-hop1',
        providerTurnId: 'agy-hop1',
        state: 'completed',
        outcome: 'failure',
        startedAt: NOW,
        completedAt: NOW + 1
      },
      { fence, turnScope: AGENT_JOURNAL_THREAD_SCOPE }
    )
    await journal.appendItem(
      { provider: 'orca', clientMessageId: 'agy-hop1-limit' },
      {
        kind: 'status',
        ...agentSessionFailureWords(
          agentSessionFailureFact('usageLimitReached', { usageLimit: { resetsAt } }),
          { surface: 'row' }
        )
      },
      { fence, turnScope: { kind: 'turn', turnItemId: turnAId } }
    )
    const c1 = await usageLimitContinueMutation({
      sessionId: SESSION,
      cut: {
        turnItemId: turnAId,
        resetsAt: resetsAt ?? NOW + 1000,
        resetFromSwitch: true
      },
      at: NOW + 1000,
      expectedRuntimeFence: fence
    })
    await journal.write({
      kind: 'submission',
      input: {
        clientMessageId: c1.envelope.clientOperationId,
        body: c1.body,
        fence,
        origin: 'host',
        handoverRecorded: true,
        usageLimitContinuation: c1.usageLimitContinuation,
        payloadFingerprint: agentSessionSendBodyFingerprint(SESSION, c1.body)
      }
    })
    await rig!.settleAccepted(c1.envelope.clientOperationId, 'agy-c1')
    const turnB = {
      provider: 'legacy' as const,
      agent: 'antigravity',
      sessionId: SESSION,
      recordId: 'agy-hop2'
    }
    const turnBId = agentJournalItemKey(turnB)
    await journal.appendItem(
      turnB,
      {
        kind: 'turn',
        turnId: 'agy-hop2',
        providerTurnId: 'agy-hop2',
        userItemId: agentJournalSubmissionKey(c1.envelope.clientOperationId),
        state: 'completed',
        outcome: 'failure',
        startedAt: NOW + 1001,
        completedAt: NOW + 1002
      },
      { fence, turnScope: AGENT_JOURNAL_THREAD_SCOPE }
    )
    await journal.appendItem(
      { provider: 'orca', clientMessageId: 'agy-hop2-limit' },
      {
        kind: 'status',
        ...agentSessionFailureWords(
          agentSessionFailureFact('usageLimitReached', { usageLimit: { resetsAt } }),
          { surface: 'row' }
        )
      },
      { fence, turnScope: { kind: 'turn', turnItemId: turnBId } }
    )
    // Second Continue (different move timestamp -> different tag when resetsAt is null), rejected before handover.
    const c2 = await usageLimitContinueMutation({
      sessionId: SESSION,
      cut: {
        turnItemId: turnAId,
        resetsAt: resetsAt ?? NOW + 2000,
        resetFromSwitch: true
      },
      at: NOW + 2000,
      expectedRuntimeFence: fence
    })
    await journal.write({
      kind: 'submission',
      input: {
        clientMessageId: c2.envelope.clientOperationId,
        body: c2.body,
        fence,
        origin: 'host',
        handoverRecorded: true,
        usageLimitContinuation: c2.usageLimitContinuation,
        payloadFingerprint: agentSessionSendBodyFingerprint(SESSION, c2.body)
      }
    })
    await journal.write({
      kind: 'dispatch',
      input: {
        clientMessageId: c2.envelope.clientOperationId,
        fence,
        state: 'rejected',
        ...agentSessionFailureWords(agentSessionFailureFact('hostRestarted'), {
          surface: 'rejection'
        })
      }
    })
    expect(await journal.reads.usageLimitSweepCut()).toMatchObject({
      turnItemId: turnAId,
      ...(resetsAt !== null ? { resetsAt } : {}),
      signedOut: expect.objectContaining({ cause: 'quota', turnItemId: turnBId })
    })
  }
)

it('does not auto-continue a limit without a reset time after more than 24 hours across a restart', async () => {
  let clock = NOW
  let selected = 'acct-a'
  const home = () => ({ variable: 'CODEX_HOME' as const, path: `/tmp/${selected}` })
  rig = await createQueuedMessageTestRig({
    restartable: true,
    now: () => clock,
    accountKey: () => selected,
    acquiredAccountHome: home,
    probeOwner: async () => ({ outcome: 'pid-absent' as const }),
    attach: { accountHome: home() },
    hostDeps: { launchAccountHome: async () => home() },
    usageLimitAutoContinue: {
      isEnabled: () => true,
      isAccountSwitchingEnabled: () => true,
      isAutomaticAccountSwitchingOn: () => true,
      isWorkspaceAsleep: () => false,
      subscribe: () => () => {},
      accountWitness: () => selected,
      launchAccountId: () => selected
    }
  })
  const { host, store } = rig
  await eventually(() =>
    expect(host.collaboratorsForTests().sessions.get(SESSION)?.child?.phase).toBe('ready')
  )
  await store.setSessionTabVisibility(SESSION, true)
  const { journal } = await host.conversation(SESSION)
  const fence = store.getRecord(SESSION)!.lease.runtimeFence
  await appendUsageLimitedTurn(journal, { fence, resetsAt: null, at: NOW })

  // Move to the next account and simulate a restart 5 days later.
  selected = 'acct-b'
  clock = NOW + 5 * 24 * 60 * 60 * 1000
  await rig.crashRestartHostFromDisk()
  await rig.host.conversation(SESSION)
  for (let i = 0; i < 8; i++) {
    clock += 10_000
    await rig.host.usageLimitContinue.tick()
    await new Promise<void>((r) => setImmediate(r))
    if (rig.host.collaboratorsForTests().sessions.get(SESSION)?.child?.phase === 'starting') {
      rig.proveOpen()
    }
  }
  expect(await savedContinues(rig)).toEqual([])
  expect(rig.dispatch).not.toHaveBeenCalled()
})

it.each(['auto-room', 'hand-pick-follows', 'hand-pick-move-all'] as const)(
  'still continues a limit without a reset time when an account becomes usable 25 hours later without a restart (%s)',
  async (mode) => {
    let clock = NOW
    let selected = 'acct-a'
    let room = false
    let manualAt: number | undefined
    const home = () => ({ variable: 'CODEX_HOME' as const, path: `/tmp/${selected}` })
    rig = await createQueuedMessageTestRig({
      restartable: true,
      now: () => clock,
      accountKey: () => selected,
      acquiredAccountHome: home,
      probeOwner: async () => ({ outcome: 'pid-absent' as const }),
      attach: { accountHome: home() },
      hostDeps: { launchAccountHome: async () => home() },
      usageLimitAutoContinue: {
        isEnabled: () => true,
        isAccountSwitchingEnabled: () => true,
        isAutomaticAccountSwitchingOn: () => mode === 'auto-room',
        followsPickedAccount: () => mode === 'hand-pick-follows',
        manualSwitchAt: () => manualAt ?? 0,
        accountUsage: async () => ({
          scope: selected,
          account: {
            key: selected,
            read: () => reading(room ? 0 : 100, clock, clock + 3600_000),
            refresh: () => true
          }
        }),
        isWorkspaceAsleep: () => false,
        subscribe: () => () => {},
        accountWitness: () => selected,
        launchAccountId: () => selected,
        automaticSwitchAdapters:
          mode === 'auto-room'
            ? new Map([
                [
                  'codex',
                  {
                    provider: 'codex',
                    label: 'Codex',
                    after: () => NOW - 1,
                    idle: () => true,
                    stateKey: () => `${selected}:${room}`,
                    switch: async ({ cuts, commitAtCut }) => {
                      if (!room) {
                        return { reasons: [{ cut: cuts[0], reason: 'all-cooling-down' as const }] }
                      }
                      return commitAtCut(cuts[0], async () => {
                        selected = 'acct-b'
                        return { ...cuts[0], movedTo: 'acct-b' }
                      })
                    }
                  }
                ]
              ])
            : undefined
      }
    })
    const { host, store } = rig
    await eventually(() =>
      expect(host.collaboratorsForTests().sessions.get(SESSION)?.child?.phase).toBe('ready')
    )
    await store.setSessionTabVisibility(SESSION, true)
    const { journal } = await host.conversation(SESSION)
    const fence = store.getRecord(SESSION)!.lease.runtimeFence
    await appendUsageLimitedTurn(journal, { fence, resetsAt: null, at: NOW })

    const tickOnce = async () => {
      clock += 10_000
      await rig!.host.usageLimitContinue.tick()
      await new Promise<void>((r) => setImmediate(r))
      if (rig!.host.collaboratorsForTests().sessions.get(SESSION)?.child?.phase === 'starting') {
        rig!.proveOpen()
      }
    }

    await tickOnce()
    await tickOnce()
    expect(selected).toBe('acct-a')
    expect(rig.dispatch).not.toHaveBeenCalled()

    clock = NOW + 25 * 3600_000
    room = true
    if (mode !== 'auto-room') {
      selected = 'acct-b'
      manualAt = clock
      if (mode === 'hand-pick-move-all') {
        await host.usageLimitContinue.selected.enqueue({
          provider: 'codex',
          switchedAt: clock,
          current: () => true,
          usable: () => true
        })
      }
    }
    await eventually(async () => {
      await tickOnce()
      expect(selected).toBe('acct-b')
      expect(rig!.dispatch).toHaveBeenCalledTimes(1)
    })
  }
)

it.each([
  'stale-later-peer-move',
  'stale-before-second-move',
  'fresh-1h-restart-auto-room-25h',
  'fresh-1h-restart-peer-move-25h'
] as const)('guards pre-startup resetless age at startup (%s)', async (scenario) => {
  let clock = NOW
  let selected = scenario === 'stale-before-second-move' ? 'acct-b' : 'acct-a'
  let roomOpen = scenario === 'stale-before-second-move'
  let switchCalls = 0
  const home = () => ({ variable: 'CODEX_HOME' as const, path: `/tmp/${selected}` })
  const withAdapter =
    scenario === 'stale-before-second-move' || scenario === 'fresh-1h-restart-auto-room-25h'
  rig = await createQueuedMessageTestRig({
    restartable: true,
    now: () => clock,
    accountKey: () => selected,
    acquiredAccountHome: home,
    probeOwner: async () => ({ outcome: 'pid-absent' as const }),
    attach: { accountHome: home() },
    hostDeps: { launchAccountHome: async () => home() },
    usageLimitAutoContinue: {
      isEnabled: () => true,
      isAccountSwitchingEnabled: () => true,
      isAutomaticAccountSwitchingOn: () => true,
      isWorkspaceAsleep: () => false,
      subscribe: () => () => {},
      accountWitness: () => selected,
      launchAccountId: () => selected,
      automaticSwitchAdapters: withAdapter
        ? new Map([
            [
              'codex',
              {
                provider: 'codex',
                label: 'Codex',
                after: () => NOW - 1,
                idle: () => true,
                stateKey: () => `${selected}:${roomOpen ? 'room' : 'spent'}`,
                ...(scenario === 'stale-before-second-move'
                  ? { onwardAccount: () => 'acct-b' }
                  : {}),
                switch: async ({ cuts, isCurrent, commitAtCut }) => {
                  const handled = roomOpen ? cuts.filter(isCurrent) : []
                  if (!handled.length) {
                    return undefined
                  }
                  const target = scenario === 'stale-before-second-move' ? 'acct-c' : 'acct-b'
                  return commitAtCut(handled[0], async () => {
                    switchCalls += 1
                    selected = target
                    return { ...handled[0], handled, movedTo: target }
                  })
                }
              }
            ]
          ])
        : undefined
    }
  })
  const { host, store } = rig
  await eventually(() =>
    expect(host.collaboratorsForTests().sessions.get(SESSION)?.child?.phase).toBe('ready')
  )
  await store.setSessionTabVisibility(SESSION, true)
  const { journal } = await host.conversation(SESSION)
  const fence = store.getRecord(SESSION)!.lease.runtimeFence
  if (scenario === 'stale-before-second-move') {
    const addTurn = async (recordId: string, at: number, userItemId?: string) => {
      const key = { provider: 'legacy' as const, agent: 'codex', sessionId: SESSION, recordId }
      const id = agentJournalItemKey(key)
      await journal.appendItem(
        key,
        {
          kind: 'turn',
          turnId: recordId,
          providerTurnId: recordId,
          ...(userItemId ? { userItemId } : {}),
          state: 'completed',
          outcome: 'failure',
          startedAt: at - 1,
          completedAt: at
        },
        { fence, turnScope: AGENT_JOURNAL_THREAD_SCOPE }
      )
      await journal.appendItem(
        { provider: 'orca', clientMessageId: `${recordId}-limit` },
        {
          kind: 'status',
          ...agentSessionFailureWords(
            agentSessionFailureFact('usageLimitReached', { usageLimit: { resetsAt: null } }),
            { surface: 'row' }
          )
        },
        { fence, turnScope: { kind: 'turn', turnItemId: id } }
      )
      return id
    }
    const turnAId = await addTurn('hop1-stale', NOW - 1)
    const c1 = await usageLimitContinueMutation({
      sessionId: SESSION,
      cut: { turnItemId: turnAId, resetsAt: NOW, resetFromSwitch: true },
      at: NOW,
      expectedRuntimeFence: fence
    })
    await journal.write({
      kind: 'submission',
      input: {
        clientMessageId: c1.envelope.clientOperationId,
        body: c1.body,
        fence,
        origin: 'host',
        handoverRecorded: true,
        usageLimitContinuation: c1.usageLimitContinuation,
        payloadFingerprint: agentSessionSendBodyFingerprint(SESSION, c1.body)
      }
    })
    await rig.settleAccepted(c1.envelope.clientOperationId, 'hop1-c1')
    await addTurn('hop2-stale', NOW + 2, agentJournalSubmissionKey(c1.envelope.clientOperationId))
  } else {
    await appendUsageLimitedTurn(journal, { fence, resetsAt: null, at: NOW })
  }

  const stale = scenario.startsWith('stale-')
  clock = NOW + (stale ? 5 * 24 * 60 * 60 * 1000 : 60 * 60 * 1000)
  await rig.crashRestartHostFromDisk()
  await rig.host.conversation(SESSION)
  const tickOnce = async () => {
    clock += 10_000
    await rig!.host.usageLimitContinue.tick()
    await new Promise<void>((r) => setImmediate(r))
    if (rig!.host.collaboratorsForTests().sessions.get(SESSION)?.child?.phase === 'starting') {
      rig!.proveOpen()
    }
  }
  for (let i = 0; i < 3; i++) {
    await tickOnce()
  }
  if (stale) {
    if (scenario === 'stale-later-peer-move') {
      selected = 'acct-b'
      for (let i = 0; i < 8; i++) {
        await tickOnce()
      }
    }
    expect(switchCalls).toBe(0)
    expect(selected).toBe('acct-b')
    expect(await savedContinues(rig)).toEqual([])
    expect(rig.dispatch).not.toHaveBeenCalled()
    return
  }
  expect(rig.dispatch).not.toHaveBeenCalled()
  clock = NOW + 25 * 60 * 60 * 1000
  roomOpen = true
  if (scenario === 'fresh-1h-restart-peer-move-25h') {
    selected = 'acct-b'
  }
  await eventually(async () => {
    await tickOnce()
    expect(selected).toBe('acct-b')
    expect(switchCalls).toBe(scenario === 'fresh-1h-restart-auto-room-25h' ? 1 : 0)
    expect(rig!.dispatch).toHaveBeenCalledTimes(1)
  })
})
