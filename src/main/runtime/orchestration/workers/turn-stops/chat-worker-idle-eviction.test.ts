import { afterEach, expect, it, vi } from 'vitest'
import { agentSessionFailureFact } from '#shared/agent-session/failures/agent-session-failure'
import { agentSessionFailureWords } from '#shared/agent-session/failures/agent-session-failure-words'
import { testOrcaSessionId } from '#shared/agent-session/identity/orca-session-address-test-fixture'
import { OPENCODE_ACP_DIALECT } from '../../../../acp/acp-dialects/opencode-dialect'
import { AcpStructuredLane } from '../../../../acp/journal/acp-structured-lane'
import { providerTimelineSink } from '../../../../native-chat/agent-session-timeline/provider-timeline-plan'
import { setStructuredAgentSessionHost } from '../../../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import { recordingStructuredAgentSessionLogger } from '../../../../native-chat/agent-session-wire/host/testing/structured-agent-session-logger.test-fixture'
import {
  HOST_TEST_LOCATION,
  HOST_TEST_NOW as NOW,
  hostTestOperationId
} from '../../../../native-chat/agent-session-wire/host/testing/structured-agent-session-host-test-data.test-fixture'
import { eventually } from '../../../../native-chat/agent-session-wire/host/testing/structured-agent-session-queued-message-rig-provider.test-fixture'
import {
  createQueuedMessageTestRig,
  QUEUED_RIG_CALLER,
  type QueuedMessageTestRig
} from '../../../../native-chat/agent-session-wire/host/testing/structured-agent-session-queued-message-rig.test-fixture'
import { AGENT_DONE_QUIET_MS } from '#shared/agent-status/lifecycle/agent-transitions'
import { agentSessionConversationCommandFields } from '#shared/agent-session/conversation-context/agent-session-conversation-command'
import { structuredAgentSessionCommandTurn } from '#shared/agent-session/view/structured-agent-session-command-turn-identity'
import { releaseStoredAgentSessionOwnerAfterSurfaceClose } from '../../../agent-session/ownership/agent-session-surface-release-transition'
import type * as DistroCatalog from '../../../../wsl/discovery/distro-catalog'
import { resolveRunningWslDistros } from '../../../../wsl/discovery/wsl-running-distro-cache'
import { OrcaRuntimeService } from '../../../orca-runtime'
import { projectWorkerFleet } from '../../../rpc/methods/orchestration/worker/fleet/worker-list-projection'
import { OrchestrationDb } from '../../db/orchestration-db'
import { readWorkerPresence } from '../../db/worker-presence/worker-presence-store'
import { refreshWorkerDockActivity } from '../../dock/worker-dock-activity'
import { readWorkerDock } from '../../dock/worker-dock-read'
import {
  createRuntimeRestoredMailRedrive,
  RESTORED_MAIL_RECHECK_MS,
  RESTORED_MAIL_TICK_MS
} from '../../mailbox/notifications/restored-mail-redrive'
import { StructuredSessionMail } from '../../mailbox/routing/structured-session-mail'
import {
  offerMailToAnyAgent,
  offerRestoredMailOnlyToRunningAgent,
  restoredMailNeedsRunningAgent
} from '../../mailbox/structured-pointer/restored-mail-admission'
import { OrchestrationStructuredMailboxPointerDelivery } from '../../mailbox/structured-pointer/structured-mailbox-pointer-delivery'
import { createStructuredMailboxPointerHost } from '../../mailbox/structured-pointer/structured-mailbox-pointer-host'
import { structuredWorkerOwesWork } from '../../terminal-authority/structured-sessions/structured-worker-custody'
import {
  mintStructuredWorkerHandle,
  mintStructuredWorkerPaneKey,
  structuredWorkerIdentities,
  structuredWorkerProcessIncarnation
} from '../../terminal-authority/structured-sessions/structured-worker-identity'
import { createSessionWorkerLivenessReader } from '../lifecycle/session-worker-liveness'
import { chatWorkerTurnStopReporter } from './chat-worker-turn-stops'
import { observeWorker } from './worker-presence-report'

const SESSION = testOrcaSessionId('3a4b5c6d-1e2f-4a3b-8c4d-5e6f7a8b9c0d')
const COORDINATOR_SESSION = '22222222-2222-4222-8222-222222222222'
const HANDLE = mintStructuredWorkerHandle()
const IDLE_MS = 30 * 60_000
const DAY_MS = 24 * 60 * 60_000

const { platform } = process
const runningDistros = vi.hoisted(() => vi.fn(async (): Promise<string[]> => []))
vi.mock('../../../../wsl/discovery/distro-catalog', async (importOriginal) => ({
  ...(await importOriginal<typeof DistroCatalog>()),
  listRunningWslDistrosAsync: (options: object) => resolveRunningWslDistros(runningDistros, options)
}))

let db: OrchestrationDb | undefined
let rig: QueuedMessageTestRig | undefined
let lane: AcpStructuredLane | undefined
let runtime: MailRuntime | undefined
let stopReporter: (() => void) | undefined
let activeMailboxes: string[] = []

class MailRuntime extends OrcaRuntimeService {
  passSettled(mailbox: string): Promise<void> {
    return this.parts.mail.orchestrationStructuredMailboxPointerDelivery.afterPass(
      mailbox,
      async () => {}
    )
  }

  stopMail(): void {
    this.parts.mail.mailPointerRepointScheduler.clear()
    this.parts.mail.stopRestoredMailRedrive()
  }
}

async function cleanup() {
  Object.defineProperty(process, 'platform', { value: platform })
  runtime?.stopMail()
  runtime = undefined
  stopReporter?.()
  stopReporter = undefined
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

async function startWorker(options?: {
  asleep?: boolean
  distro?: string
  agent?: 'claude'
  wireMail?: boolean
}) {
  await cleanup()
  const database = new OrchestrationDb(':memory:')
  db = database
  const run = database.runs.createRun({
    objective: 'check build output',
    coordinatorHandle: 'term_coordinator',
    coordinatorPaneKey: 'tab_coordinator:11111111-1111-4111-8111-111111111111'
  })
  const task = database.tasks.createTask({ spec: 'inspect a file', runId: run.id })
  const { dispatch } = database.workerStarts.createStartingWorkerDispatch({
    creator: { kind: 'system' },
    maxDepth: 10,
    taskId: task.id,
    startOptions: options?.agent ? { agent: options.agent } : {}
  })
  const mailbox = `dispatch:${dispatch.id}`
  activeMailboxes.push(mailbox)
  database.workerAuthority.prepareStartingWorkerAuthority({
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
  database.workerDispatches.markWorkerDispatchReady(dispatch.id)
  database.db
    .prepare('UPDATE dispatch_contexts SET creator_orca_session_id = ? WHERE id = ?')
    .run(COORDINATOR_SESSION, dispatch.id)

  const clock = { now: NOW }
  const observedStatuses: { status: string | null; commandOnly?: true }[] = []
  const stopTimers = new Set<() => void>()
  const turnStopDeps = { getDb: () => database, notify: () => {}, isWaitingForMail: () => false }
  const createDelivery = (targetMailbox = mailbox) =>
    new OrchestrationStructuredMailboxPointerDelivery({
      getDb: () => database,
      getMessageWaiters: () => undefined,
      resolveStructuredTarget: (handle) =>
        handle === targetMailbox
          ? { sessionId: SESSION, dispatchId: handle.startsWith('dispatch:') ? dispatch.id : null }
          : null,
      getCliCommand: () => 'orca',
      senderSnapshot: () => ({ name: 'Coordinator', agent: null }),
      host: createStructuredMailboxPointerHost()
    })
  const mailDelivery = options?.wireMail ? createDelivery() : undefined
  const mail = mailDelivery
    ? new StructuredSessionMail({
        getPointerDelivery: () => mailDelivery,
        botStatusChanged: () => {},
        getModelWait: () => ({ observe: () => {}, end: () => {} }),
        getTurnStopReportDeps: () => turnStopDeps,
        getExistingDb: () => database,
        deliverMailbox: () => {},
        failDispatchOnExit: () => {},
        publishSleepingMail: () => {}
      })
    : undefined
  const reporter = options?.wireMail
    ? chatWorkerTurnStopReporter(
        turnStopDeps,
        (fn) => {
          stopTimers.add(fn)
          return () => stopTimers.delete(fn)
        },
        undefined,
        undefined,
        () => clock.now
      )
    : undefined
  stopReporter = reporter?.stop

  const current = await createQueuedMessageTestRig({
    sessionId: SESSION,
    ...(options?.agent ? { agent: options.agent } : {}),
    restartable: true,
    now: () => clock.now,
    idleSweep: { idleMs: () => IDLE_MS },
    ...(options?.distro ? { location: { ...HOST_TEST_LOCATION, wslDistro: options.distro } } : {}),
    ...(mail ? { beforeAttach: (host) => setStructuredAgentSessionHost(host) } : {}),
    hostDeps: {
      hasOpenDispatch: (record, _settlement, pastDecidedRests) =>
        structuredWorkerOwesWork(database, record, pastDecidedRests),
      ...(mail
        ? {
            onSessionStatusChanged: (summary) => {
              observedStatuses.push({ status: summary.status, commandOnly: summary.commandOnly })
              mail.onStatus(summary)
            }
          }
        : {})
    },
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
  if (reporter) {
    current.host.subscribeTurnCompletions({
      id: 'idle-eviction-turn-stops',
      includePrompts: true,
      emit: (event) => void reporter.onTurnAttention(event, current.host.readStatusSummary)
    })
  }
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
    agent: options?.agent ?? 'codex',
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

  const flushStopTimers = () => {
    clock.now += AGENT_DONE_QUIET_MS + 1
    const due = [...stopTimers]
    stopTimers.clear()
    due.forEach((run) => run())
  }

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

  /** The rest its coordinator hears of, unless the worker is still waiting for mail. */
  const reportRest = (waitingForMail = false) =>
    observeWorker(
      database,
      { kind: 'local', dispatch },
      {
        presence: 'at-rest',
        fence: 'turn:work',
        legacyStopKey: 'turn:work',
        rest: { from: HANDLE, reason: 'finished', lastOutput: 'done' }
      },
      { getDb: () => database, notify: () => {}, isWaitingForMail: () => waitingForMail }
    )

  const sweepPastIdleWindow = async () => {
    clock.now += IDLE_MS + 1
    await lifetime.idleSweep.tick()
  }

  const readDock = () => {
    const party = `orca_session_id:${COORDINATOR_SESSION}`
    refreshWorkerDockActivity(database, party, {
      parts: {
        records: { getTerminalProcessIncarnation: () => null },
        host: { readObservedAgentStatusPaneIdentityFn: () => ({ kind: 'unobserved' }) },
        agents: {
          readAgentStatusOfPanes: () => [],
          getAgentStatusTerminalHandleForPaneKey: () => undefined
        }
      }
    })
    return readWorkerDock(database, { party, direction: 'around', currentOnly: true }).rows.find(
      (row) => row.dispatchId === dispatch.id
    )
  }

  const project = (includeResumeGuidance = false) => {
    const fleet = projectWorkerFleet({
      rows: database.terminalListing.listWorkerTerminalResources({
        dispatchIds: [dispatch.id],
        limit: 1
      }),
      attentionFacts: database.terminalListing.getWorkerAttentionFactsForDispatches(
        [dispatch.id],
        NOW
      ),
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

  const insertMail = (body: string, to = mailbox) =>
    database.messages.insertMessage({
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
    const delivery = createDelivery(targetMailbox)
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
    clock,
    current,
    database,
    dispatch,
    mailbox,
    run,
    lifetime,
    timeline,
    sink,
    observedStatuses,
    record: () => current.store.requireWritableRecord(SESSION),
    finishTurn,
    flushStopTimers,
    reportRest,
    sweepPastIdleWindow,
    agentRunning: () => !!sessions.get(SESSION)?.child,
    presence: () => readWorkerPresence(database, dispatch.id),
    readDock,
    project,
    crashMidTurn,
    createDelivery,
    insertMail,
    runBootRedrive
  }
}

it('idle-stops a worker whose open task is at a reported rest, and mail starts it again', async () => {
  const rested = await startWorker()
  await rested.finishTurn('success')
  expect(rested.reportRest()).toBe(true)
  // Only the idle window looks past the open task: other releases still count it.
  await rested.current.host.releaseIdleSession(SESSION, true)
  expect(rested.agentRunning()).toBe(true)
  await rested.sweepPastIdleWindow()
  expect(rested.agentRunning()).toBe(false)
  expect(structuredWorkerOwesWork(rested.database, rested.record())).toBe(true)
  // Its dock row leaves a day after the stop, however long ago the worker became ready.
  const stoppedAt = NOW + IDLE_MS + 1
  rested.database.db
    .prepare('UPDATE worker_dock_facts SET changed_at = ? WHERE dispatch_id = ?')
    .run(stoppedAt - 2 * DAY_MS, rested.dispatch.id)
  vi.useFakeTimers({ toFake: ['Date'], now: stoppedAt + DAY_MS - 1 })
  expect(rested.readDock()?.state).toBe('idle')
  vi.setSystemTime(stoppedAt + DAY_MS)
  expect(rested.readDock()).toBeUndefined()
  vi.useRealTimers()
  expect(rested.project(true).worker).toMatchObject({
    stage: { dispatch: 'dispatched', activity: 'done' },
    attention: { requiresAction: false },
    nextAction: { kind: 'none' }
  })

  const starts = rested.current.starts.mock.calls.length
  const dispatches = rested.current.dispatch.mock.calls.length
  rested.insertMail('One more thing')
  rested.createDelivery().deliverForHandle(rested.mailbox)
  await eventually(() => {
    expect(rested.current.starts.mock.calls.length).toBe(starts + 1)
    expect(rested.current.dispatch.mock.calls.length).toBe(dispatches + 1)
  })

  const undecided = await startWorker()
  await undecided.finishTurn('success')
  expect(undecided.reportRest(true)).toBe(false)
  await undecided.sweepPastIdleWindow()
  expect(undecided.agentRunning()).toBe(true)

  // Stopping it would read as a crash its coordinator must recover.
  const failed = await startWorker()
  await failed.finishTurn('failure')
  expect(failed.reportRest()).toBe(true)
  await failed.sweepPastIdleWindow()
  expect(failed.agentRunning()).toBe(true)

  // A recurring or distant schedule dies with the agent, and no mail would replace it.
  const scheduled = await startWorker()
  scheduled.current.adapter.awaitsSchedule = (_id, _now, anyTime) => anyTime === true
  await scheduled.finishTurn('success')
  expect(scheduled.reportRest()).toBe(true)
  await scheduled.sweepPastIdleWindow()
  expect(scheduled.agentRunning()).toBe(true)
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
  expect(
    inJournal.database.structuredMailSends.getStructuredMailSends(inJournal.mailbox)
  ).toHaveLength(1)
  expect((await inJournal.current.drafts()).map((card) => card.state)).toEqual(['waiting'])
  // Prevent the old process from draining the queued card before quit finishes evicting the idle provider.
  inJournal.current.host.deps.queuedAgentMessageOwed = () => 'unavailable'
  await inJournal.finishTurn('success')
  await inJournal.current.host.flushAllStreamedEvents({ trigger: 'quit' })
  await inJournal.current.crashRestartHostFromDisk()
  setStructuredAgentSessionHost(inJournal.current.host)
  structuredWorkerIdentities.forget(HANDLE)

  expect(inJournal.record().lease.deathEvidence?.evictedIdle).toBe(true)
  expect(
    inJournal.database.structuredMailSends.getStructuredMailSends(inJournal.mailbox)
  ).toHaveLength(1)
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

it.each(['in db', 'in journal'])(
  'keeps mail restored at launch (%s) for a stopped distro, and hands it over once it runs',
  async (where) => {
    const distro = `restored-${where.replace(' ', '-')}`
    const worker = await startWorker({ distro })
    const { current, mailbox } = worker
    if (where === 'in journal') {
      current.adapter.steeringMode = () => 'queue'
      worker.insertMail('Restored follow up')
      const accepted = Promise.withResolvers<void>()
      worker.createDelivery().deliverForHandle(mailbox, undefined, accepted.resolve)
      await accepted.promise
      expect((await current.drafts()).map((card) => card.state)).toEqual(['waiting'])
      current.host.deps.queuedAgentMessageOwed = () => 'unavailable'
    }
    await worker.finishTurn('success')
    await current.host.flushAllStreamedEvents({ trigger: 'quit' })
    if (where === 'in db') {
      worker.insertMail('Restored follow up')
    }
    await current.crashRestartHostFromDisk()
    setStructuredAgentSessionHost(current.host)
    structuredWorkerIdentities.forget(HANDLE)
    const starts = current.starts.mock.calls.length
    const dispatches = current.dispatch.mock.calls.length

    Object.defineProperty(process, 'platform', { value: 'win32' })
    const { offered, passes } = worker.runBootRedrive()
    expect(offered).toEqual([mailbox])
    await Promise.all(passes)
    await current.host.queued.refresh.andDeliver(SESSION)
    expect(current.starts.mock.calls.length).toBe(starts)

    runningDistros.mockResolvedValue([distro])
    await resolveRunningWslDistros(runningDistros, { startedAfter: performance.now() })
    await eventually(() => expect(current.dispatch.mock.calls.length).toBe(dispatches + 1))
    const sent = current.dispatch.mock.calls[dispatches]![0]
    expect(JSON.stringify(sent.body)).toContain('Restored follow up')
    await current.settleAccepted(sent.clientMessageId, 'restored')
    await current.host.queued.refresh.andDeliver(SESSION)
    expect(current.starts.mock.calls.length).toBe(starts + 1)
    expect(current.dispatch.mock.calls.length).toBe(dispatches + 1)
  }
)

it.each(['the distro runs', 'a person sends it'])(
  'keeps a card waiting behind a turn when its distro stops, until %s',
  async (until) => {
    const distro = `card-until-${until.replaceAll(' ', '-')}`
    const worker = await startWorker({ distro })
    const { current } = worker
    current.adapter.steeringMode = () => 'queue'
    worker.insertMail('Waiting follow up')
    const accepted = Promise.withResolvers<void>()
    worker.createDelivery().deliverForHandle(worker.mailbox, undefined, accepted.resolve)
    await accepted.promise
    const [card] = await current.drafts()
    expect(card?.state).toBe('waiting')

    Object.defineProperty(process, 'platform', { value: 'win32' })
    await worker.finishTurn('success')
    await current.host.queued.refresh.andDeliver(SESSION)
    expect(await current.drafts()).toEqual([card])
    expect(current.dispatch).not.toHaveBeenCalled()

    if (until === 'the distro runs') {
      runningDistros.mockResolvedValue([distro])
      await resolveRunningWslDistros(runningDistros, { startedAfter: performance.now() })
    } else {
      expect(await current.sendNow(card!.messageId)).toMatchObject({ ok: true })
    }
    await eventually(() => expect(current.dispatch).toHaveBeenCalledTimes(1))
    expect(JSON.stringify(current.dispatch.mock.calls[0]![0].body)).toContain('Waiting follow up')
  }
)

it('keeps personal, user-stopped, closed, mid-turn, crashed, failed, asleep, and pre-existing records without evictedIdle stopped at launch', async () => {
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

  // Idle-evicted personal chats (orca_session_id: mailboxes) stay stopped at launch.
  const personal = await startWorker()
  await personal.finishTurn('success')
  await personal.current.host.flushAllStreamedEvents({ trigger: 'quit' })
  expect(personal.record().lease.deathEvidence?.evictedIdle).toBe(true)
  await assertRefusedAtLaunch(personal, `orca_session_id:${SESSION}`)

  // Stopped on purpose with waiting mail stays stopped (worker and coordinator).
  const userStopped = await startWorker()
  await userStopped.finishTurn('success')
  await userStopped.current.host.serialize(SESSION, () =>
    userStopped.lifetime.stopAgent(SESSION, { recorded: 'user-stop' })
  )
  expect(userStopped.record().lease.deathEvidence?.evictedIdle).toBeUndefined()
  expect(userStopped.readDock()?.state).toBe('unexpected')
  await assertRefusedAtLaunch(userStopped)
  await assertRefusedAtLaunch(userStopped, `run:${userStopped.run.id}`)

  // Explicitly closed chat with evictedIdle stays stopped at launch (worker and coordinator).
  const closedChat = await startWorker()
  await closedChat.finishTurn('success')
  await closedChat.current.host.flushAllStreamedEvents({ trigger: 'quit' })
  await closedChat.current.store.backfillBackgroundSessions(() => false)
  await closedChat.current.store.setSessionTabVisibility(SESSION, false)
  expect(closedChat.current.store.isSessionExplicitlyClosed(SESSION)).toBe(true)
  await assertRefusedAtLaunch(closedChat)
  await assertRefusedAtLaunch(closedChat, `run:${closedChat.run.id}`)

  // Mid-turn quit stays unexpected and stopped at launch (worker and coordinator).
  const evictedMidTurn = await startWorker()
  await evictedMidTurn.current.host.flushAllStreamedEvents({ trigger: 'quit' })
  expect(evictedMidTurn.record().lease.deathEvidence?.evictedIdle).toBeUndefined()
  expect(evictedMidTurn.readDock()?.state).toBe('unexpected')
  await assertRefusedAtLaunch(evictedMidTurn)
  await assertRefusedAtLaunch(evictedMidTurn, `run:${evictedMidTurn.run.id}`)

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
  await assertRefusedAtLaunch(crashed, `run:${crashed.run.id}`)

  // Usage-limited and non-usage-limited failed turns stay as today.
  const usageLimited = await startWorker()
  await usageLimited.finishTurn('failure', true)
  await usageLimited.current.host.flushAllStreamedEvents({ trigger: 'quit' })
  expect(usageLimited.record().lease.deathEvidence?.evictedIdle).toBeUndefined()
  expect(usageLimited.readDock()?.state).toBe('unexpected')
  await assertRefusedAtLaunch(usageLimited)
  await assertRefusedAtLaunch(usageLimited, `run:${usageLimited.run.id}`)

  const failedTurn = await startWorker()
  await failedTurn.finishTurn('failure', false)
  await failedTurn.current.host.flushAllStreamedEvents({ trigger: 'quit' })
  expect(failedTurn.record().lease.deathEvidence?.evictedIdle).toBeUndefined()
  expect(failedTurn.readDock()?.state).toBe('unexpected')
  await assertRefusedAtLaunch(failedTurn)
  await assertRefusedAtLaunch(failedTurn, `run:${failedTurn.run.id}`)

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
  await assertRefusedAtLaunch(legacyRecord, `run:${legacyRecord.run.id}`)

  // Asleep workspace with evictedIdle does not wake at launch (worker and coordinator).
  const asleep = await startWorker({ asleep: true })
  await asleep.finishTurn('success')
  await asleep.current.host.flushAllStreamedEvents({ trigger: 'quit' })
  expect(asleep.record().lease.deathEvidence?.evictedIdle).toBe(true)
  await assertRefusedAtLaunch(asleep)
  await assertRefusedAtLaunch(asleep, `run:${asleep.run.id}`)
})

async function startCompactedWorker(starter: 'orca' | 'person', restFirst = true) {
  const worker = await startWorker({ agent: 'claude', wireMail: true })
  const { host } = worker.current
  await eventually(() => expect(worker.presence()).toMatchObject({ presence: 'working' }))
  await worker.finishTurn('success')
  await eventually(() => expect(host.readStatusSummary(SESSION)?.status).toBe('idle'))
  if (restFirst) {
    worker.flushStopTimers()
    expect(worker.presence()).toMatchObject({ presence: 'resting', report: null })
  }
  const compactId = hostTestOperationId()
  const compact = await host.conversationCommand(QUEUED_RIG_CALLER, {
    envelope: worker.current.envelope(
      agentSessionConversationCommandFields('compact'),
      'agentSession.conversationCommand',
      compactId
    ),
    command: 'compact',
    ...(starter === 'orca' ? { idle: true as const } : { userSend: true as const })
  })
  expect(compact).toMatchObject({ ok: true, value: { command: 'compact', state: 'completed' } })
  // Wait for the opened command turn itself to publish, not the earlier pending-send status.
  await eventually(() => {
    expect(host.readStatusSummary(SESSION)).toMatchObject({ status: 'working', commandOnly: true })
    expect(host.publishedWork(SESSION)?.activeTurn?.turnId).toBe(
      structuredAgentSessionCommandTurn(compactId).turnId
    )
  })
  worker.flushStopTimers()
  expect(worker.presence()).toMatchObject({ presence: 'resting', report: null })
  return worker
}

it.each([
  ['orca', true],
  ['person', true],
  ['person', false]
] as const)(
  'rests a worker compacted by %s (rest recorded first: %s) and idle-stops it afterward',
  async (starter, restFirst) => {
    const worker = await startCompactedWorker(starter, restFirst)
    worker.current.finishCompact()
    await eventually(() =>
      expect(worker.current.host.readStatusSummary(SESSION)?.status).toBe('idle')
    )
    worker.flushStopTimers()
    expect(worker.presence()).toMatchObject({ presence: 'resting', report: null })
    await worker.sweepPastIdleWindow()
    expect(worker.agentRunning()).toBe(false)
  }
)

it('still records a real turn directly after a command with no idle gap, and records its end as resting', async () => {
  const worker = await startCompactedWorker('orca')
  // A real turn opens while the command is still working, moving straight from commandOnly to real work.
  const edgesBeforeRealTurn = worker.observedStatuses.length
  worker.timeline.apply([{ type: 'turn.open', turn: 'after-compact', at: worker.clock.now }])
  await worker.sink.written?.()
  await eventually(() => {
    const summary = worker.current.host.readStatusSummary(SESSION)
    expect(summary?.status).toBe('working')
    expect(summary?.commandOnly).toBeUndefined()
  })
  expect(worker.observedStatuses.slice(edgesBeforeRealTurn)).toEqual([
    { status: 'working', commandOnly: undefined }
  ])
  expect(worker.presence()).toMatchObject({ presence: 'working' })

  worker.current.finishCompact()
  worker.timeline.apply([
    {
      type: 'item.open',
      item: 'msg-after-compact',
      join: { turn: 'after-compact' },
      body: { kind: 'message', role: 'assistant', blocks: [{ type: 'text', text: 'all set' }] }
    },
    {
      type: 'turn.end',
      turn: 'after-compact',
      state: 'completed',
      outcome: 'success',
      at: worker.clock.now
    }
  ])
  await worker.sink.written?.()
  await eventually(() =>
    expect(worker.current.host.readStatusSummary(SESSION)?.status).toBe('idle')
  )
  worker.flushStopTimers()
  expect(worker.presence()).toMatchObject({ presence: 'resting', report: null })
  await worker.sweepPastIdleWindow()
  expect(worker.agentRunning()).toBe(false)
})
