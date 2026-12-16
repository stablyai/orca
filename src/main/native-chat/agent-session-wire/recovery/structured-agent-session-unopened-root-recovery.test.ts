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
import { SqlAgentSessionJournal } from '../../agent-session-journal/journal-sql-store'
import { SqlJournalAppends } from '../../agent-session-journal/journal-sql-appends'
import { openStructuredAgentSessionConversationJournal } from '../host/structured-agent-session-conversation-open'
import { recordingStructuredAgentSessionLogger } from '../host/testing/structured-agent-session-logger.test-fixture'
import { DaemonClient } from '../../../daemon/transport/client/daemon-client'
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
    getConversation: () => view,
    replacedRuntime: () => undefined,
    usageLimitContinueCancelReceipt: () => undefined,
    isSessionTabVisible: (id: string) => id === SESSION,
    isSessionInBackground: () => false,
    listVisibleSessionIds: () => [SESSION],
    listBackgroundSessionIds: () => []
  }
  const clock = { now: NOW, blocked: false }
  const recordsChanged = vi.fn<(...ids: string[]) => void>()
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
      recordsChanged.mockImplementation((...ids) => listener(ids, false))
      return () => recordsChanged.mockReset()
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
    recordsChanged,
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
  const { recovery, journalDatabase, recordsChanged, store, readTurn } =
    await seedRunningRoot(onTestFinished)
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
  using _unindexed = vi
    .spyOn(journalDatabase.readers, 'database')
    .mockResolvedValue({ kind: 'running-root-chats', sessionIds: null })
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
  const io = [database.mock.calls.length, epoch.mock.calls.length]
  for (let tick = 0; tick < 360; tick++) {
    clock.now += 10_000
    recovery.tick()
    await recovery.recoverNow([])
  }
  expect(reconcileLeases).toHaveBeenCalledTimes(3)
  expect([database.mock.calls.length, epoch.mock.calls.length]).toEqual(io)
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
    expect([probes().length, fixture.onExternalCommit.mock.calls.length]).toEqual([
      1 + external,
      external
    ])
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
  const daemon = { ...placement.daemon, launchNonce: 'start' }
  using identity = vi.spyOn(client, 'getDaemonIdentity').mockReturnValue(daemon)
  using connection = vi.spyOn(client, 'getAuthenticatedConnectionGeneration').mockReturnValue(1)
  using events = vi.spyOn(client, 'onEvent')
  relaySignals.watchProviderRelayClient(client)
  using request = vi.spyOn(client, 'request').mockResolvedValue({ relays: [] })
  request.mockRejectedValueOnce(new Error('disconnect'))
  using route = vi.spyOn(relayRoute, 'providerRelayRoute').mockReturnValue({
    current: async () => client,
    all: async () => [client],
    appVersion: '',
    idleStopMs: () => null
  })
  let now = 0
  const wake = vi.fn((id: string) => relays.clear(id))
  const relays = unopenedRelays(() => now, wake)
  const ids = Array.from({ length: 1_025 }, (_, rank) => `relay-${rank}`)
  const park = (size: number) => {
    for (let rank = 0; rank < size; rank++) {
      relays.park(String(rank), { ...placement, relayId: ids[rank] }, true)
    }
  }
  park(ids.length)
  const tick = async (at: number) => {
    now = at
    relays.tick()
    await new Promise<void>((resolve) => setImmediate(resolve))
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
  const scans = entries.mock.calls.length + values.mock.calls.length
  expect(namedWake).toEqual(['2', 1, 0])
  expect([wake.mock.calls.length, scans, openWake.mock.calls.length]).toEqual([1_025, 0, 1])
  for (const size of [100, 1_000]) {
    park(size)
    identity.mockReturnValue(null)
    wake.mockClear()
    await tick(now + 300_000)
    expect(wake.mock.calls).toEqual([['0']])
    identity.mockReturnValue({ ...daemon, launchNonce: 'next-start' })
    await tick(now + 300_000)
    expect(wake.mock.calls).toEqual([['0'], ['1']])
    relays.dispose()
  }
  await tick(now + 300_000)
  expect(route).toHaveBeenCalledTimes(6)
})
