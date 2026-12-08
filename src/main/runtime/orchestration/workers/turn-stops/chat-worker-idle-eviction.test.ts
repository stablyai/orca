import { afterEach, expect, it, vi } from 'vitest'
import { agentSessionFailureFact } from '../../../../../shared/agent-session/failures/agent-session-failure'
import { agentSessionFailureWords } from '../../../../../shared/agent-session/failures/agent-session-failure-words'
import { testOrcaSessionId } from '../../../../../shared/agent-session/identity/orca-session-address-test-fixture'
import {
  WORKER_DOCK_UNVERIFIED_READY_MS,
  workerDockNeedsAttention
} from '../../../../../shared/orchestration/dock/worker-dock'
import { OPENCODE_ACP_DIALECT } from '../../../../acp/acp-dialects/opencode-dialect'
import { AcpStructuredLane } from '../../../../acp/journal/acp-structured-lane'
import { providerTimelineSink } from '../../../../native-chat/agent-session-timeline/provider-timeline-plan'
import { setStructuredAgentSessionHost } from '../../../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import { recordingStructuredAgentSessionLogger } from '../../../../native-chat/agent-session-wire/host/testing/structured-agent-session-logger.test-fixture'
import {
  HOST_TEST_LOCATION,
  HOST_TEST_NOW as NOW
} from '../../../../native-chat/agent-session-wire/host/testing/structured-agent-session-host-test-data.test-fixture'
import { eventually } from '../../../../native-chat/agent-session-wire/host/testing/structured-agent-session-queued-message-rig-provider.test-fixture'
import {
  createQueuedMessageTestRig,
  type QueuedMessageTestRig
} from '../../../../native-chat/agent-session-wire/host/testing/structured-agent-session-queued-message-rig.test-fixture'
import { releaseStoredAgentSessionOwnerAfterSurfaceClose } from '../../../agent-session/ownership/agent-session-surface-release-transition'
import { projectWorkerFleet } from '../../../rpc/methods/orchestration/worker/fleet/worker-list-projection'
import { sessionWorkerActivity } from '../../../rpc/methods/orchestration/worker/session-worker-projection'
import { sessionWorkerState } from '../../../rpc/methods/orchestration/worker/session-worker-state'
import { OrchestrationDb } from '../../db/orchestration-db'
import { refreshWorkerDockActivity } from '../../dock/worker-dock-activity'
import { readWorkerDock } from '../../dock/worker-dock-read'
import {
  createRuntimeRestoredMailRedrive,
  RESTORED_MAIL_RECHECK_MS,
  RESTORED_MAIL_TICK_MS
} from '../../mailbox/notifications/restored-mail-redrive'
import {
  offerMailToAnyAgent,
  offerRestoredMailOnlyToRunningAgent,
  restoredMailNeedsRunningAgent
} from '../../mailbox/structured-pointer/restored-mail-admission'
import { OrchestrationStructuredMailboxPointerDelivery } from '../../mailbox/structured-pointer/structured-mailbox-pointer-delivery'
import { createStructuredMailboxPointerHost } from '../../mailbox/structured-pointer/structured-mailbox-pointer-host'
import {
  mintStructuredWorkerHandle,
  mintStructuredWorkerPaneKey,
  structuredWorkerIdentities,
  structuredWorkerProcessIncarnation
} from '../../terminal-authority/structured-sessions/structured-worker-identity'
import { createSessionWorkerLivenessReader } from '../lifecycle/session-worker-liveness'

const SESSION = testOrcaSessionId('3a4b5c6d-1e2f-4a3b-8c4d-5e6f7a8b9c0d')
const COORDINATOR_SESSION = '22222222-2222-4222-8222-222222222222'
const HANDLE = mintStructuredWorkerHandle()

let db: OrchestrationDb | undefined
let rig: QueuedMessageTestRig | undefined
let lane: AcpStructuredLane | undefined
let activeMailboxes: string[] = []

async function cleanup() {
  vi.useRealTimers()
  for (const mailbox of activeMailboxes.splice(0)) {
    offerMailToAnyAgent(mailbox)
  }
  lane?.dispose()
  structuredWorkerIdentities.forget(HANDLE)
  setStructuredAgentSessionHost(null)
  await rig?.dispose()
  db?.close()
  lane = undefined
  rig = undefined
  db = undefined
}

afterEach(cleanup)

async function startWorker(options?: { asleep?: boolean }) {
  await cleanup()
  const database = new OrchestrationDb(':memory:')
  db = database
  const run = database.createRun({
    objective: 'check build output',
    coordinatorHandle: 'term_coordinator',
    coordinatorPaneKey: 'tab_coordinator:11111111-1111-4111-8111-111111111111'
  })
  const task = database.createTask({ spec: 'inspect a file', runId: run.id })
  const { dispatch } = database.createStartingWorkerDispatch({
    creator: { kind: 'system' },
    maxDepth: 10,
    taskId: task.id,
    startOptions: {}
  })
  const mailbox = `dispatch:${dispatch.id}`
  activeMailboxes.push(mailbox)
  database.prepareStartingWorkerAuthority({
    dispatchId: dispatch.id,
    handle: HANDLE,
    paneKey: mintStructuredWorkerPaneKey(SESSION),
    processIncarnation: structuredWorkerProcessIncarnation(SESSION),
    hostScope: JSON.stringify({ kind: 'local', hostId: 'local' }),
    worktreeId: HOST_TEST_LOCATION.workspaceId,
    terminalOwnership: 'created',
    effects: [],
    setupState: 'not_applicable'
  })
  database.markWorkerDispatchReady(dispatch.id)
  database.db
    .prepare('UPDATE dispatch_contexts SET creator_orca_session_id = ? WHERE id = ?')
    .run(COORDINATOR_SESSION, dispatch.id)

  const current = await createQueuedMessageTestRig({
    sessionId: SESSION,
    restartable: true,
    ...(options?.asleep
      ? {
          usageLimitAutoContinue: {
            isEnabled: () => true,
            isWorkspaceAsleep: () => true,
            subscribe: () => () => {}
          }
        }
      : {})
  })
  rig = current
  setStructuredAgentSessionHost(current.host)
  await current.store.setSessionTabVisibility(SESSION, true)
  const { sessions, lifetime } = current.host.collaboratorsForTests()
  await eventually(() => expect(sessions.get(SESSION)?.child?.phase).toBe('ready'))
  const child = sessions.get(SESSION)?.child
  const sink = providerTimelineSink(current.providerEvents())
  if (!child?.generation || !sink) {
    throw new Error('expected the attached provider')
  }

  const timeline = new AcpStructuredLane({
    sink,
    sessionId: SESSION,
    agent: 'codex',
    agentName: 'Worker',
    generation: child.generation,
    providerSessionId: 'fixture-thread',
    dialect: OPENCODE_ACP_DIALECT,
    logger: recordingStructuredAgentSessionLogger().logger,
    onInputAccepted: () => {},
    onFailed: (reason) => {
      throw new Error(reason)
    }
  })
  lane = timeline
  timeline.apply([{ type: 'turn.open', turn: 'work', at: NOW - 100 }])
  await sink.written?.()

  const finishTurn = async (outcome: 'success' | 'failure', usageLimited = false) => {
    timeline.apply([
      ...(usageLimited
        ? [
            {
              type: 'item.open' as const,
              item: 'usage-limit-work',
              join: { turn: 'work' },
              body: {
                kind: 'status' as const,
                ...agentSessionFailureWords(
                  agentSessionFailureFact('usageLimitReached', {
                    usageLimit: { resetsAt: NOW + 60_000 }
                  }),
                  { surface: 'row' }
                )
              }
            }
          ]
        : []),
      { type: 'turn.end', turn: 'work', state: 'completed', outcome, at: NOW - 1 }
    ])
    await sink.written?.()
  }

  const readDock = () => {
    const party = `orca_session_id:${COORDINATOR_SESSION}`
    refreshWorkerDockActivity(database, party, {
      readAgentStatusOfPanes: () => [],
      readObservedAgentStatusPaneIdentityFn: () => ({ kind: 'unobserved' }),
      getAgentStatusTerminalHandleForPaneKey: () => undefined,
      getTerminalProcessIncarnation: () => null
    })
    return readWorkerDock(database, { party, direction: 'around', currentOnly: true }).rows.find(
      (row) => row.dispatchId === dispatch.id
    )
  }

  const project = (includeResumeGuidance = false) => {
    const fleet = projectWorkerFleet({
      rows: database.listWorkerTerminalResources({ dispatchIds: [dispatch.id], limit: 1 }),
      attentionFacts: database.getWorkerAttentionFactsForDispatches([dispatch.id], NOW),
      statuses: [],
      observeSession: createSessionWorkerLivenessReader(
        database,
        [],
        undefined,
        includeResumeGuidance ? { includeResumeGuidance: true } : {}
      ),
      limit: 1,
      now: NOW
    })
    const projected = fleet.workers[0]!
    return { worker: projected, durable: fleet.durable.get(dispatch.id)! }
  }

  const crashMidTurn = async () => {
    timeline.apply([{ type: 'session.ended', verdict: { state: 'interrupted', completedAt: NOW } }])
    await sink.written?.()
    await current.host.handleAdapterEvent({
      type: 'ended',
      sessionId: SESSION,
      cause: 'unexpected-exit',
      reason: 'provider process exited',
      failure: agentSessionFailureFact('providerExited', {
        detail: { text: 'fixture process exit code 42', audience: 'log' }
      }),
      fence: child.fence,
      acquisitionGeneration: child.generation!,
      observedAt: NOW
    })
  }

  const createDelivery = () =>
    new OrchestrationStructuredMailboxPointerDelivery({
      getDb: () => database,
      getMessageWaiters: () => undefined,
      resolveStructuredTarget: (handle) =>
        handle === mailbox ? { sessionId: SESSION, dispatchId: dispatch.id } : null,
      getCliCommand: () => 'orca',
      senderSnapshot: () => ({ name: 'Coordinator', agent: null }),
      host: createStructuredMailboxPointerHost()
    })

  const insertMail = (body: string, to = mailbox) =>
    database.insertMessage({
      from: 'term_coordinator',
      to,
      subject: 'Follow up',
      body,
      type: 'status',
      runId: run.id
    })

  /** Runs the real boot restored-mail redrive pass once and returns which mailboxes were offered. */
  const runBootRedrive = (targetMailbox = mailbox) => {
    activeMailboxes.push(targetMailbox)
    const delivery = createDelivery()
    const offered: string[] = []
    const passes: Promise<void>[] = []
    const redrive = createRuntimeRestoredMailRedrive({
      hasDb: () => true,
      closedForQuit: () => false,
      resolveTarget: (handle) => (handle === targetMailbox ? { sessionId: SESSION } : null),
      deliver: (handle) => {
        offered.push(handle)
        offerRestoredMailOnlyToRunningAgent(handle)
        const pass = new Promise<void>((resolve) => {
          delivery.deliverForHandle(handle, undefined, resolve)
        })
        passes.push(pass)
        return pass
      },
      now: () => Date.now()
    })
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] })
    redrive.start([targetMailbox])
    vi.advanceTimersByTime(RESTORED_MAIL_RECHECK_MS[0] + RESTORED_MAIL_TICK_MS)
    redrive.stop()
    vi.useRealTimers()
    return { offered, passes, delivery }
  }

  return {
    current,
    database,
    dispatch,
    mailbox,
    run,
    lifetime,
    record: () => current.store.requireWritableRecord(SESSION),
    finishTurn,
    readDock,
    project,
    crashMidTurn,
    createDelivery,
    insertMail,
    runBootRedrive
  }
}

it('shows a clean idle worker evicted on quit as Idle across dock, fleet, and activity, and ages it out after a day', async () => {
  const worker = await startWorker()
  await worker.finishTurn('success')
  await worker.current.host.flushAllStreamedEvents({ trigger: 'quit' })

  expect(worker.record().lease.deathEvidence?.evictedIdle).toBe(true)
  // Simulate an Orca restart where the in-memory structured worker registry starts empty.
  structuredWorkerIdentities.forget(HANDLE)

  const dock = worker.readDock()
  expect(dock).toMatchObject({ state: 'idle', stoppable: true, settlement: null })
  expect(workerDockNeedsAttention(dock!.state)).toBe(false)

  // Callers without includeResumeGuidance (crew snapshots, orchestration projections) see the same decision.
  const { worker: projected, durable } = worker.project(false)
  expect(projected).toMatchObject({
    liveness: { verdict: 'exited' },
    stage: { activity: 'done' },
    attention: { requiresAction: false, categories: [] },
    nextAction: { kind: 'none', argv: [] }
  })
  expect(sessionWorkerState(projected, durable)).toBe('working')
  expect(sessionWorkerActivity(projected, SESSION, new Map())).toBe('done')

  // Cleanly evicted idle rows still age out of the dock after WORKER_DOCK_UNVERIFIED_READY_MS.
  worker.database.db
    .prepare('UPDATE worker_dock_facts SET changed_at = ? WHERE dispatch_id = ?')
    .run(Date.now() - WORKER_DOCK_UNVERIFIED_READY_MS - 60_000, worker.dispatch.id)
  expect(worker.readDock()).toBeUndefined()
})

it('resumes a cleanly idle-evicted worker at launch to deliver mail accepted during quit (in db or already admitted to journal)', async () => {
  // Case 1: mail accepted in orchestration.db during quit, not yet admitted to the journal.
  const inDb = await startWorker()
  await inDb.finishTurn('success')
  await inDb.current.host.flushAllStreamedEvents({ trigger: 'quit' })
  expect(inDb.record().lease.deathEvidence?.evictedIdle).toBe(true)
  inDb.insertMail('Follow up waiting in orchestration db')
  await inDb.current.crashRestartHostFromDisk()
  setStructuredAgentSessionHost(inDb.current.host)
  structuredWorkerIdentities.forget(HANDLE)

  const startsBeforeInDb = inDb.current.starts.mock.calls.length
  const dispatchesBeforeInDb = inDb.current.dispatch.mock.calls.length
  const { offered: offeredInDb, passes: passesInDb } = inDb.runBootRedrive()
  expect(offeredInDb).toEqual([inDb.mailbox])
  // PR #55636 invariant: global restoredMailboxes restriction stays intact for the mailbox.
  expect(restoredMailNeedsRunningAgent(inDb.mailbox)).toBe(true)
  await eventually(() => {
    expect(inDb.current.starts.mock.calls.length).toBe(startsBeforeInDb + 1)
    expect(inDb.current.dispatch.mock.calls.length).toBe(dispatchesBeforeInDb + 1)
  })
  const dispatchedInDb = inDb.current.dispatch.mock.calls[dispatchesBeforeInDb]![0]
  expect(JSON.stringify(dispatchedInDb.body)).toContain('Follow up waiting in orchestration db')
  await inDb.current.settleAccepted(dispatchedInDb.clientMessageId, 'msg-in-db')
  await Promise.all(passesInDb)

  // Case 2: mail already admitted to the chat journal before quit, held behind restart pause at reopen.
  const inJournal = await startWorker()
  inJournal.current.adapter.steeringMode = () => 'queue'
  inJournal.insertMail('Follow up already admitted during quit')
  const preQuitDelivery = inJournal.createDelivery()
  await new Promise<void>((resolve) => {
    preQuitDelivery.deliverForHandle(inJournal.mailbox, undefined, resolve)
  })
  expect(inJournal.database.getStructuredMailSends(inJournal.mailbox)).toHaveLength(1)
  expect((await inJournal.current.drafts()).map((card) => card.state)).toEqual(['waiting'])
  // Prevent the old process from draining the queued card before quit finishes evicting the idle provider.
  inJournal.current.host.deps.queuedAgentMessageOwed = () => 'unavailable'
  await inJournal.finishTurn('success')
  await inJournal.current.host.flushAllStreamedEvents({ trigger: 'quit' })
  await inJournal.current.crashRestartHostFromDisk()
  setStructuredAgentSessionHost(inJournal.current.host)
  structuredWorkerIdentities.forget(HANDLE)

  expect(inJournal.record().lease.deathEvidence?.evictedIdle).toBe(true)
  expect(inJournal.database.getStructuredMailSends(inJournal.mailbox)).toHaveLength(1)
  const reopenedJournal = (await inJournal.current.host.conversation(SESSION)).journal
  expect(
    (await reopenedJournal.queuedMessages.pauses()).some((pause) => pause.reason === 'restarted')
  ).toBe(true)

  const startsBeforeJournal = inJournal.current.starts.mock.calls.length
  const dispatchesBeforeJournal = inJournal.current.dispatch.mock.calls.length

  // An ordinary settle pass (not the launch pass) must not lift the restart hold or start the worker.
  offerMailToAnyAgent(inJournal.mailbox)
  await new Promise<void>((resolve) => {
    inJournal.createDelivery().deliverForHandle(inJournal.mailbox, undefined, resolve)
  })
  expect(inJournal.current.starts.mock.calls.length).toBe(startsBeforeJournal)
  expect(
    (await reopenedJournal.queuedMessages.pauses()).some((pause) => pause.reason === 'restarted')
  ).toBe(true)

  // Launch pass lifts the restart hold and stays in flight until the agent starts and hands over.
  const releaseStart = inJournal.current.holdNextStart()
  let passSettled = false
  const { offered: offeredJournal, passes: passesJournal } = inJournal.runBootRedrive()
  void Promise.all(passesJournal).then(() => {
    passSettled = true
  })
  expect(offeredJournal).toEqual([inJournal.mailbox])
  await eventually(() => {
    expect(inJournal.current.starts.mock.calls.length).toBe(startsBeforeJournal + 1)
  })
  expect(passSettled).toBe(false)
  releaseStart()
  await eventually(() => {
    expect(inJournal.current.dispatch.mock.calls.length).toBe(dispatchesBeforeJournal + 1)
  })
  const dispatchedJournal = inJournal.current.dispatch.mock.calls[dispatchesBeforeJournal]![0]
  expect(JSON.stringify(dispatchedJournal.body)).toContain('Follow up already admitted during quit')
  expect(
    (await reopenedJournal.queuedMessages.pauses()).some((pause) => pause.reason === 'restarted')
  ).toBe(false)
  await inJournal.current.settleAccepted(dispatchedJournal.clientMessageId, 'msg-in-journal')
  await Promise.all(passesJournal)
  expect(passSettled).toBe(true)
})

it('keeps non-worker, user-stopped, closed, mid-turn, crashed, failed, asleep, and pre-existing records without evictedIdle stopped at launch', async () => {
  const assertRefusedAtLaunch = async (
    worker: Awaited<ReturnType<typeof startWorker>>,
    targetMailbox = worker.mailbox
  ) => {
    worker.insertMail('Must not wake this chat at launch', targetMailbox)
    const startsBefore = worker.current.starts.mock.calls.length
    const { offered } = worker.runBootRedrive(targetMailbox)
    expect(offered).toEqual([])
    expect(worker.current.starts.mock.calls.length).toBe(startsBefore)
    // Direct restored-mail send admission must also refuse without starting the chat.
    offerRestoredMailOnlyToRunningAgent(targetMailbox)
    const outcome = await createStructuredMailboxPointerHost().send({
      sessionId: SESSION,
      dispatchId: targetMailbox.startsWith('dispatch:') ? worker.dispatch.id : null,
      mailboxHandle: targetMailbox,
      operationId: `op-${Date.now()}`,
      expectedRuntimeFence: worker.record().lease.runtimeFence,
      body: {
        kind: 'message',
        role: 'user',
        blocks: [{ type: 'text', text: 'Direct restored attempt' }]
      },
      stillOwed: () => true
    })
    expect(outcome).toEqual({ kind: 'refused' })
    expect(worker.current.starts.mock.calls.length).toBe(startsBefore)
  }

  // Idle-evicted non-worker chats (coordinator run: and personal orca_session_id: mailboxes) stay stopped at launch.
  const nonWorker = await startWorker()
  await nonWorker.finishTurn('success')
  await nonWorker.current.host.flushAllStreamedEvents({ trigger: 'quit' })
  expect(nonWorker.record().lease.deathEvidence?.evictedIdle).toBe(true)
  await assertRefusedAtLaunch(nonWorker, `run:${nonWorker.run.id}`)
  await assertRefusedAtLaunch(nonWorker, `orca_session_id:${SESSION}`)

  // Stopped on purpose with waiting mail stays stopped.
  const userStopped = await startWorker()
  await userStopped.finishTurn('success')
  await userStopped.current.host.serialize(SESSION, () =>
    userStopped.lifetime.stopAgent(SESSION, { recorded: 'user-stop' })
  )
  expect(userStopped.record().lease.deathEvidence?.evictedIdle).toBeUndefined()
  expect(userStopped.readDock()?.state).toBe('unexpected')
  await assertRefusedAtLaunch(userStopped)

  // Explicitly closed chat with evictedIdle stays stopped at launch.
  const closedChat = await startWorker()
  await closedChat.finishTurn('success')
  await closedChat.current.host.flushAllStreamedEvents({ trigger: 'quit' })
  await closedChat.current.store.backfillBackgroundSessions(() => false)
  await closedChat.current.store.setSessionTabVisibility(SESSION, false)
  expect(closedChat.current.store.isSessionExplicitlyClosed(SESSION)).toBe(true)
  await assertRefusedAtLaunch(closedChat)

  // Mid-turn quit stays unexpected and stopped at launch.
  const evictedMidTurn = await startWorker()
  await evictedMidTurn.current.host.flushAllStreamedEvents({ trigger: 'quit' })
  expect(evictedMidTurn.record().lease.deathEvidence?.evictedIdle).toBeUndefined()
  expect(evictedMidTurn.readDock()?.state).toBe('unexpected')
  await assertRefusedAtLaunch(evictedMidTurn)

  // Crashed mid-turn stays as today (resumeByMail set, evictedIdle absent, not started at launch).
  const crashed = await startWorker()
  await crashed.crashMidTurn()
  expect(crashed.record().lease.deathEvidence?.evictedIdle).toBeUndefined()
  expect(crashed.record().lease.deathEvidence?.resumeByMail).toBe(true)
  expect(crashed.readDock()?.state).toBe('unexpected')
  expect(crashed.project(true).worker).toMatchObject({
    attention: { requiresAction: true, categories: ['interruption'] },
    nextAction: { kind: 'recover' }
  })
  await assertRefusedAtLaunch(crashed)

  // Usage-limited and non-usage-limited failed turns stay as today.
  const usageLimited = await startWorker()
  await usageLimited.finishTurn('failure', true)
  await usageLimited.current.host.flushAllStreamedEvents({ trigger: 'quit' })
  expect(usageLimited.record().lease.deathEvidence?.evictedIdle).toBeUndefined()
  expect(usageLimited.readDock()?.state).toBe('unexpected')
  await assertRefusedAtLaunch(usageLimited)

  const failedTurn = await startWorker()
  await failedTurn.finishTurn('failure', false)
  await failedTurn.current.host.flushAllStreamedEvents({ trigger: 'quit' })
  expect(failedTurn.record().lease.deathEvidence?.evictedIdle).toBeUndefined()
  expect(failedTurn.readDock()?.state).toBe('unexpected')
  await assertRefusedAtLaunch(failedTurn)

  // Old record without evictedIdle behaves as today (dock unexpected, not started at launch).
  const legacyRecord = await startWorker()
  await legacyRecord.finishTurn('success')
  await releaseStoredAgentSessionOwnerAfterSurfaceClose(legacyRecord.current.store, {
    sessionId: SESSION,
    expectedFence: legacyRecord.record().lease.runtimeFence,
    now: NOW + 1
  })
  await legacyRecord.current.crashRestartHostFromDisk()
  setStructuredAgentSessionHost(legacyRecord.current.host)
  expect(legacyRecord.record().lease.deathEvidence?.evictedIdle).toBeUndefined()
  expect(legacyRecord.readDock()?.state).toBe('unexpected')
  expect(legacyRecord.project(false).worker.nextAction.kind).toBe('recover')
  await assertRefusedAtLaunch(legacyRecord)

  // Asleep workspace with evictedIdle does not wake at launch.
  const asleep = await startWorker({ asleep: true })
  await asleep.finishTurn('success')
  await asleep.current.host.flushAllStreamedEvents({ trigger: 'quit' })
  expect(asleep.record().lease.deathEvidence?.evictedIdle).toBe(true)
  await assertRefusedAtLaunch(asleep)
})

it('does not set evictedIdle when a person-typed message is queued, edit-held, stopped-paused, or sent during quit', async () => {
  // 1. Person-typed queued card held under an active edit hold when the idle worker evicts.
  const editHeld = await startWorker()
  const editDraft = editHeld.current.send('Person message held for editing', 'queue-if-active')
  expect(await editDraft.result).toMatchObject({ ok: true })
  const [queuedCard] = await editHeld.current.journal().queuedMessages.list()
  expect(queuedCard).toBeDefined()
  const hold = await editHeld.current.host.queuedMessageEditHold(
    { callerKey: 'client-test' },
    {
      sessionId: SESSION,
      action: 'acquire',
      editId: 'edit-1',
      messageId: queuedCard!.messageId,
      expectedBodyFingerprint: queuedCard!.fingerprint
    }
  )
  expect(hold).toMatchObject({ status: 'held' })
  await editHeld.finishTurn('success')
  await editHeld.current.host.flushAllStreamedEvents({ trigger: 'quit' })
  expect(editHeld.record().lease.deathEvidence?.evictedIdle).toBeUndefined()
  expect(editHeld.readDock()?.state).toBe('unexpected')
  expect(editHeld.project(false).worker.nextAction.kind).toBe('recover')

  // 2. Person-typed queued card held behind a stopped-turn pause when the idle worker evicts.
  const stoppedPaused = await startWorker()
  const pausedDraft = stoppedPaused.current.send('Person message behind stop', 'queue-if-active')
  expect(await pausedDraft.result).toMatchObject({ ok: true })
  await stoppedPaused.current.stop()
  await stoppedPaused.finishTurn('success')
  await stoppedPaused.current.host.flushAllStreamedEvents({ trigger: 'quit' })
  expect(stoppedPaused.record().lease.deathEvidence?.evictedIdle).toBeUndefined()
  expect(stoppedPaused.readDock()?.state).toBe('unexpected')
  expect(stoppedPaused.project(false).worker.nextAction.kind).toBe('recover')

  // 3. Person-typed direct send accepted during quit eviction.
  const typedDuringQuit = await startWorker()
  await typedDuringQuit.finishTurn('success')
  const fence = typedDuringQuit.record().lease.runtimeFence
  const [, sentDuringQuit] = await Promise.all([
    typedDuringQuit.current.host.flushAllStreamedEvents({ trigger: 'quit' }),
    typedDuringQuit.current.send('Person message typed during quit', undefined, { fence }).result
  ])
  expect(sentDuringQuit).toMatchObject({ ok: true })
  expect(typedDuringQuit.record().lease.deathEvidence?.evictedIdle).toBeUndefined()
  expect(typedDuringQuit.readDock()?.state).toBe('unexpected')
  expect(typedDuringQuit.project(false).worker.nextAction.kind).toBe('recover')
})
