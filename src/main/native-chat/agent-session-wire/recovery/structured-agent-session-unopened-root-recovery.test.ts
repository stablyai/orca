import { withEndedPooledRunPart } from '../../../../shared/agent-session/lifecycle/agent-session-run-placement'
import * as relaysApi from '../../../provider-relay/app-provider-relays'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, onTestFinished, vi } from 'vitest'
import { agentSessionFailureWords } from '../../../../shared/agent-session/failures/agent-session-failure-words'
import { agentSessionFailureFact } from '../../../../shared/agent-session/failures/agent-session-failure'
import { AGENT_JOURNAL_THREAD_SCOPE } from '../../../../shared/agent-session/journal/agent-session-journal-types'
import { agentSessionConversationView } from '../../../../shared/agent-session/lifecycle/leases/agent-session-conversation-view'
import {
  closeTestAgentSessionDatabase,
  openTestAgentSessionDatabase
} from '../../../runtime/agent-session/records/agent-session-record-store-test-harness'
import { journalSqlReads } from '../../agent-session-journal/journal-sql-reads'
import { SqlAgentSessionJournal } from '../../agent-session-journal/store/journal-sql-store'
import { SqlJournalAppends } from '../../agent-session-journal/store/journal-sql-appends'
import { openStructuredAgentSessionConversationJournal } from '../host/structured-agent-session-conversation-open'
import { recordingStructuredAgentSessionLogger } from '../host/testing/structured-agent-session-logger.test-fixture'
import { DaemonClient } from '../../../daemon/transport/client/daemon-client'
import * as exitProbes from '../../../provider-relay/provider-relay-exit-probes'
import * as relayRoute from '../../../provider-relay/provider-relay-route'
import * as relaySignals from '../../../provider-relay/provider-relay-instance-signals'
import { TOOL_RELAY_FRONT_EVENT } from '../../../daemon/protocol/daemon-tool-relay-front-protocol'
import { unopenedRelays } from './structured-agent-session-unopened-relays'
import { createUnopenedRootRecovery } from './structured-agent-session-unopened-root-recovery'
import {
  NOW,
  record,
  SESSION
} from './testing/structured-agent-session-restart-resume.test-fixture'

async function seedRunningRoot(cleanup: (close: () => Promise<void>) => void, limited = false) {
  const root = await mkdtemp(join(tmpdir(), 'orca-unopened-root-'))
  cleanup(async () => {
    await closeTestAgentSessionDatabase(root)
    await rm(root, { recursive: true, force: true })
  })
  const journalDatabase = await openTestAgentSessionDatabase(root)
  const { logger, entries } = recordingStructuredAgentSessionLogger()
  const base = record()
  const view = agentSessionConversationView({
    ...base,
    lease: {
      ...base.lease,
      deathEvidence: {
        kind: 'exit-observed',
        detail: 'SIGTERM',
        observedAt: NOW + 5000,
        ownerFence: 1
      }
    }
  })
  const { session } = await openStructuredAgentSessionConversationJournal(
    { journalDatabase, logger },
    view,
    { acquisition: true }
  )
  const turn = await session.journal.appendItem(
    { provider: 'orca', clientMessageId: 'running-root' },
    { kind: 'turn', turnId: 'running-root', state: 'running', startedAt: NOW },
    { fence: 1, turnScope: AGENT_JOURNAL_THREAD_SCOPE }
  )
  if (limited) {
    await session.journal.appendItem(
      { provider: 'orca', clientMessageId: 'usage-limit' },
      {
        kind: 'status',
        tone: 'warning',
        ...agentSessionFailureWords(
          agentSessionFailureFact('usageLimitReached', { usageLimit: { resetsAt: NOW + 9000 } }),
          { surface: 'row' }
        )
      },
      { fence: 1, turnScope: { kind: 'turn', turnItemId: turn.itemId } }
    )
  }
  await session.journal.close()

  const store = {
    getConversation: (_id = SESSION) => view,
    replacedRuntime: () => undefined,
    usageLimitContinueCancelReceipt: () => undefined,
    isSessionTabVisible: (id: string): boolean => id === SESSION,
    isSessionInBackground: () => false,
    listVisibleSessionIds: () => [SESSION],
    listBackgroundSessionIds: () => []
  }
  const clock = { now: NOW, blocked: false }
  let recordsChanged: (...ids: string[]) => void
  const reconcileLeases = vi.fn(async () => !clock.blocked)
  const onRecovered = vi.fn()
  const onExternalCommit = vi.fn()
  const sessions = new Map<string, unknown>()
  const recovery = createUnopenedRootRecovery({
    openDeps: { journalDatabase, logger, store },
    store,
    sessions,
    serialize: (_id, work) => work(),
    now: () => clock.now,
    hasUnreconciled: () => clock.blocked,
    onRecordsChanged: (listener) => {
      recordsChanged = (...ids) => listener(ids, false)
      return () => {}
    },
    reconcileLeases,
    onRecovered,
    onExternalCommit,
    logger
  })
  cleanup(async () => recovery.dispose())
  const unsubscribe = journalDatabase.onSessionCommit(recovery.committed)
  cleanup(async () => unsubscribe())
  const reads = journalSqlReads(journalDatabase.readers, SESSION)
  return {
    recovery,
    reconcileLeases,
    clock,
    recordsChanged: (...ids: string[]) => recordsChanged(...ids),
    readTurn: () => reads.itemBody(turn.itemId),
    reads,
    onRecovered,
    onExternalCommit,
    entries,
    journalDatabase,
    store,
    sessions,
    identity: session.journal.identity,
    open: () =>
      openStructuredAgentSessionConversationJournal({ journalDatabase, logger }, view, {
        acquisition: true
      })
  }
}

const placement = {
  kind: 'relayed',
  fence: 1,
  relayId: 'shared',
  workload: 'work',
  daemon: { instance: 'start', pid: 12, startedAtMs: 0 },
  agent: { hostId: 'local', pid: 13, processStartTimeMs: null, spawnToken: 'test-process' }
} as const

it('wakes after a pooled part ends and skips relay proof for an unindexed chat without a running root', async () => {
  const {
    recovery,
    journalDatabase: db,
    recordsChanged,
    store,
    readTurn
  } = await seedRunningRoot(onTestFinished)
  const pooled = { ...store.getConversation(), lastRunPlacement: placement }
  using record = vi.spyOn(store, 'getConversation').mockReturnValue(pooled)
  using liveness = vi.spyOn(relaysApi, 'providerRelayRunLiveness').mockResolvedValue('kept')
  recovery.schedule([])
  await recovery.recoverNow([SESSION])
  expect(await readTurn()).toMatchObject({ state: 'running' })
  record.mockReturnValue(withEndedPooledRunPart(pooled, 'work'))
  recordsChanged(SESSION)
  await recovery.recoverNow([])
  expect(await readTurn()).toMatchObject({ state: 'interrupted' })
  record.mockReturnValue(pooled)
  using unindexed = vi.spyOn(db.readers, 'database')
  unindexed.mockResolvedValue({ kind: 'running-root-chats', sessionIds: null })
  await recovery.recoverNow([SESSION])
  expect(liveness).toHaveBeenCalledOnce()
})

it('retries the same running root when stale settlement fails before commit', async ({
  onTestFinished
}) => {
  const { recovery, readTurn, clock } = await seedRunningRoot(onTestFinished)
  using _settlement = vi
    .spyOn(SqlJournalAppends.prototype, 'settleStaleState')
    .mockRejectedValueOnce(new Error('transient stale settlement failure'))

  await recovery.recoverNow([SESSION])
  expect(await readTurn()).toMatchObject({ state: 'running' })
  clock.now += 10_000
  await recovery.recoverNow([SESSION])
  expect(await readTurn()).toMatchObject({ state: 'interrupted' })
})

it('leaves a usage-limited root running after failed repair I/O so the next sweep can settle it', async ({
  onTestFinished
}) => {
  const { recovery, readTurn, reads, clock } = await seedRunningRoot(onTestFinished, true)
  using _repair = vi
    .spyOn(SqlJournalAppends.prototype, 'appendLifecycleBatch')
    .mockRejectedValueOnce(new Error('transient usage-limit repair failure'))

  await recovery.recoverNow([SESSION])
  expect(await readTurn()).toMatchObject({ state: 'running' })
  clock.now += 10_000
  await recovery.recoverNow([SESSION])
  expect(await readTurn()).toMatchObject({ state: 'completed', outcome: 'failure' })
  expect(await reads.usageLimitCut()).toMatchObject({ resetsAt: NOW + 9000 })
})

it('notifies only committed recovery when releasing the journal owner fails', async ({
  onTestFinished
}) => {
  const { recovery, readTurn, reads, onRecovered, entries, clock } = await seedRunningRoot(
    onTestFinished,
    true
  )
  const closeError = new Error('release owner failed')
  const write = SqlAgentSessionJournal.prototype.write
  using _close = vi.spyOn(SqlAgentSessionJournal.prototype, 'write').mockImplementation(function (
    this: SqlAgentSessionJournal,
    operation,
    prepare
  ) {
    return operation.kind === 'edit-lease' && operation.operation.kind === 'release-owner'
      ? Promise.reject(closeError)
      : write.call(this, operation, prepare)
  })
  using _repair = vi
    .spyOn(SqlJournalAppends.prototype, 'appendLifecycleBatch')
    .mockRejectedValueOnce(new Error('repair did not commit'))

  await recovery.recoverNow([SESSION])
  expect(await readTurn()).toMatchObject({ state: 'running' })
  expect(onRecovered).not.toHaveBeenCalled()

  clock.now += 10_000
  await recovery.recoverNow([SESSION])
  expect(await reads.usageLimitCut()).toMatchObject({ resetsAt: NOW + 9000 })
  expect(onRecovered.mock.calls).toEqual([[SESSION]])
  const errors = entries.filter(({ fields }) => fields.scope === 'unopened-root-recovery')
  expect(errors).toHaveLength(2)
  expect(errors[0]?.fields.error).toBe(closeError)
  expect(errors[1]?.fields.error).toBe(closeError)
})

it('backs off lease reconciliation and goes idle after a different holder releases', async () => {
  const { recovery, clock, reconcileLeases, recordsChanged, journalDatabase, readTurn } =
    await seedRunningRoot(onTestFinished)
  using database = vi.spyOn(journalDatabase.readers, 'database')
  using epoch = vi.spyOn(journalDatabase, 'sessionEpoch')
  clock.blocked = true
  reconcileLeases.mockRejectedValueOnce(new Error('lease read unavailable'))
  for (const ms of [0, 9_999, 1]) {
    clock.now += ms
    await recovery.recoverNow([SESSION])
    recordsChanged('unrelated')
    expect(reconcileLeases).toHaveBeenCalledTimes(clock.now - NOW < 10_000 ? 1 : 2)
  }
  expect([database.mock.calls.length, epoch.mock.calls.length]).toEqual([0, 0])
  clock.blocked = false
  recordsChanged('different-lease-holder')
  await recovery.recoverNow([])
  expect(await readTurn()).toMatchObject({ state: 'interrupted' })
  const counts = () => [reconcileLeases, database, epoch].map((spy) => spy.mock.calls.length)
  const settled = counts()
  expect(settled[0]).toBe(3)
  for (let tick = 0; tick < 360; tick++) {
    clock.now += 10_000
    recovery.tick()
    await recovery.recoverNow([])
  }
  expect(counts()).toEqual(settled)
})

it.each(['own', 'concurrent', 'tokenless', 'owner-changed'] as const)(
  'classifies only dirty chats after recovery observes %s commits',
  async (notification) => {
    const fixture = await seedRunningRoot(onTestFinished)
    const { recovery, journalDatabase, reads, open, sessions } = fixture
    const close = SqlAgentSessionJournal.prototype.close
    using _interleave = vi
      .spyOn(SqlAgentSessionJournal.prototype, 'close')
      .mockImplementationOnce(function (this: SqlAgentSessionJournal) {
        const ownerToken = notification === 'tokenless' ? undefined : 'another-owner'
        if (notification !== 'own') {
          recovery.committed({ sessionId: SESSION, ownerToken })
        }
        if (notification === 'owner-changed') {
          const view = fixture.store.getConversation()
          fixture.store.getConversation = () => ({ ...view, lastRunPlacement: placement })
          fixture.recordsChanged(SESSION)
        }
        return close.call(this)
      })
    using requests = vi.spyOn(journalDatabase.readers, 'database')
    const probes = () =>
      requests.mock.calls.filter(([operation]) => operation.kind === 'running-root-chats')
    const tick = async () => {
      recovery.tick()
      await recovery.recoverNow([])
    }
    recovery.mark(SESSION)
    await tick()
    await tick()
    const external = Number(notification !== 'own')
    expect(probes()).toHaveLength(1 + external)
    expect(fixture.onExternalCommit).toHaveBeenCalledTimes(external)
    const { session } = await open()
    const appendRoot = (id: string) =>
      session.journal.appendItem(
        { provider: 'orca', clientMessageId: id },
        { kind: 'turn', turnId: id, state: 'running', startedAt: NOW },
        { fence: 1, turnScope: AGENT_JOURNAL_THREAD_SCOPE }
      )
    const committed = await appendRoot('committed-while-unloaded')
    await tick()
    expect(await reads.itemBody(committed.itemId)).toMatchObject({ state: 'interrupted' })
    sessions.set(SESSION, session)
    const evicted = await appendRoot('committed-while-loaded')
    await session.journal.close()
    sessions.delete(SESSION)
    await tick()
    expect(await reads.itemBody(evicted.itemId)).toMatchObject({ state: 'running' })
    recovery.mark(SESSION)
    await tick()
    expect(await reads.itemBody(evicted.itemId)).toMatchObject({ state: 'interrupted' })
  }
)

it('marks the imported conversation when an epoch first becomes readable', async ({
  onTestFinished
}) => {
  const { journalDatabase, identity } = await seedRunningRoot(onTestFinished)
  const committed = vi.fn()
  onTestFinished(journalDatabase.onSessionCommit(committed))
  const sessionId = `${SESSION}-import`
  await journalDatabase.openSession({ ...identity, sessionId, providerHandle: null })
  expect(committed.mock.calls).toEqual([[{ sessionId }]])
})

it('leaves the recovery backlog empty when classification resolves after disposal', async () => {
  const { recovery, journalDatabase, store } = await seedRunningRoot(onTestFinished)
  using _visible = vi.spyOn(store, 'isSessionTabVisible').mockReturnValue(true)
  using epoch = vi.spyOn(journalDatabase, 'sessionEpoch')
  using classify = vi
    .spyOn(journalDatabase.readers, 'database')
    .mockImplementationOnce(async () => {
      recovery.dispose()
      return { kind: 'running-root-chats', sessionIds: null }
    })
  await recovery.recoverNow(Array.from({ length: 9 }, (_, index) => String(index)))
  recovery.tick()
  await recovery.recoverNow([])
  expect(classify).toHaveBeenCalledTimes(1)
  expect(epoch).not.toHaveBeenCalled()
})

it('bounds relay polls and routes exit hints without scanning parked chats', async () => {
  const client = new DaemonClient({ socketPath: '/unused-endpoint', tokenPath: '/unused-token' })
  const identity = vi.spyOn(client, 'getDaemonIdentity')
  identity.mockReturnValue({ ...placement.daemon, launchNonce: 'start' })
  using connection = vi.spyOn(client, 'getAuthenticatedConnectionGeneration').mockReturnValue(1)
  using events = vi.spyOn(client, 'onEvent')
  relaySignals.watchProviderRelayClient(client)
  using request = vi.spyOn(client, 'request')
  request.mockRejectedValueOnce(new Error('disconnect')).mockResolvedValue({ relays: [] })
  const all = async () => [client]
  using route = vi.spyOn(relayRoute, 'providerRelayRoute')
  route.mockReturnValue({
    current: async () => client,
    all,
    appVersion: '',
    idleStopMs: () => null
  })
  let now = 0
  const wake = vi.fn((id: string) => relays.clear(id))
  const relays = unopenedRelays(() => now, wake)
  const ids = Array.from({ length: 1_025 }, (_, rank) => `relay-${rank}`)
  ids.forEach((relayId, rank) => relays.park(String(rank), 'start', relayId, true))
  const flush = () => new Promise<void>((resolve) => setImmediate(resolve))
  const tick = (at: number) => {
    now = at
    relays.tick()
    return flush()
  }
  await tick(299_999)
  expect(route).not.toHaveBeenCalled()
  await tick(300_000)
  connection.mockReturnValueOnce(1).mockReturnValueOnce(2)
  await tick(600_000)
  expect(request.mock.calls).toEqual([
    ['relayList', { relayIds: ids.slice(0, 1_024) }, 1_500],
    ['relayList', { relayIds: ['relay-1024', ...ids.slice(0, 1_023)] }, 1_500]
  ])
  const openWake = vi.fn()
  onTestFinished(relaySignals.watchProviderRelayInstance('start', openWake))
  using entries = vi.spyOn(Map.prototype, Symbol.iterator)
  using values = vi.spyOn(Map.prototype, 'values')
  events.mock.calls[0][0]({ event: TOOL_RELAY_FRONT_EVENT, payload: { keptEnded: 'relay-2' } })
  const namedWake = [wake.mock.lastCall?.[0], wake.mock.calls.length, openWake.mock.calls.length]
  client.connectedListeners.each((hello) => hello())
  expect(entries.mock.calls.length + values.mock.calls.length).toBe(0)
  expect(namedWake).toEqual(['2', 1, 0])
  expect([wake.mock.calls.length, openWake.mock.calls.length]).toEqual([1_025, 1])
  await tick(now + 300_000)
  expect(route).toHaveBeenCalledTimes(2)
  entries.mockRestore()
  values.mockRestore()
  identity.mockReturnValue(null)
  relaysApi.registerReattachableProviderRelayAgent('codex', { provider: 'codex' })
  using connect = vi.spyOn(client, 'ensureConnectedWithin').mockRejectedValue(new Error('offline'))
  using _proof = vi.spyOn(exitProbes, 'processesProvenGone').mockResolvedValue('unproven')
  for (const scenario of [100, 1_000, 'reader', 'lease'] as const) {
    const fixture = await seedRunningRoot(onTestFinished)
    const { recovery, clock, reads, journalDatabase: db, store } = fixture
    const fleet = ids.slice(0, scenario === 1_000 ? 1_000 : 100)
    const view = { ...store.getConversation(), lastRunPlacement: placement }
    store.getConversation = (sessionId = SESSION) => ({ ...view, sessionId })
    store.isSessionTabVisible = () => true
    const running = await reads.runningTurn({ root: true })
    using epoch = vi.spyOn(db, 'sessionEpoch').mockResolvedValue('epoch')
    const { readers } = db
    using classify = vi.spyOn(readers, 'database')
    classify.mockResolvedValue({ kind: 'running-root-chats', sessionIds: fleet })
    using point = vi.spyOn(readers, 'point').mockResolvedValue({ kind: 'running-turn', running })
    const liveness = vi.spyOn(relaysApi, 'providerRelayRunLiveness').mockResolvedValue('kept')
    clock.now = 0
    await recovery.recoverNow(fleet)
    expect(liveness).toHaveBeenCalledTimes(fleet.length)
    liveness.mockRestore()
    clock.blocked = scenario === 'lease'
    if (scenario === 'reader') {
      epoch.mockRejectedValue(new Error('offline'))
    }
    const probes = [connect, epoch, point]
    let next = 0
    for (let t = 10_000; t <= 60_010_000; t += 10_000) {
      probes.forEach((spy) => spy.mockClear())
      clock.now = t
      if (t === 910_000) {
        epoch.mockResolvedValue('epoch')
        clock.blocked = false
        fixture.recordsChanged('other-holder')
      }
      recovery.tick()
      await flush()
      await recovery.recoverNow([])
      const due = scenario === 'lease' && t < 1_200_000 ? t === 910_000 : t % 300_000 === 0
      const io = Number(due && (scenario !== 'reader' || t >= 910_000))
      expect(probes.map((spy) => spy.mock.calls.length)).toEqual([io, Number(due), io])
      expect(epoch.mock.calls).toEqual(due ? [[fleet[next++ % fleet.length]]] : [])
    }
    expect([classify.mock.calls.length, request.mock.calls.length]).toEqual([1, 2])
    recovery.dispose()
  }
})
