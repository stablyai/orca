import { afterEach, describe, expect, it, vi } from 'vitest'
import { agentSessionFailureFact } from '../../../../../shared/agent-session/failures/agent-session-failure'
import { agentSessionFailureWords } from '../../../../../shared/agent-session/failures/agent-session-failure-words'
import { testOrcaSessionId } from '../../../../../shared/agent-session/identity/orca-session-address-test-fixture'
import { AGENT_JOURNAL_THREAD_SCOPE } from '#shared/agent-session/journal/agent-session-journal-types'
import { OPENCODE_ACP_DIALECT } from '../../../../acp/acp-dialects/opencode-dialect'
import { AcpStructuredLane } from '../../../../acp/journal/acp-structured-lane'
import { deferred } from '../../../../acp/process/testing/acp-scripted-agent.test-support'
import { providerTimelineSink } from '../../../../native-chat/agent-session-timeline/provider-timeline-plan'
import { setStructuredAgentSessionHost } from '../../../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import { recordingStructuredAgentSessionLogger } from '../../../../native-chat/agent-session-wire/host/testing/structured-agent-session-logger.test-fixture'
import {
  HOST_TEST_LOCATION,
  HOST_TEST_NOW as NOW,
  hostTestAttachParams,
  hostTestOperationId
} from '../../../../native-chat/agent-session-wire/host/testing/structured-agent-session-host-test-data.test-fixture'
import { eventually } from '../../../../native-chat/agent-session-wire/host/testing/structured-agent-session-queued-message-rig-provider.test-fixture'
import {
  createQueuedMessageTestRig,
  QUEUED_RIG_CALLER,
  type QueuedMessageTestRig
} from '../../../../native-chat/agent-session-wire/host/testing/structured-agent-session-queued-message-rig.test-fixture'
import type { StructuredAgentSessionRequestFailure } from '../../../../native-chat/agent-session-wire/observations/structured-agent-session-request-failures'
import { OrchestrationDb } from '../../db/orchestration-db'
import { readWorkerPresence } from '../../db/worker-presence/worker-presence-store'
import {
  parseFederatedLifecycle,
  parseRelayedMessage
} from '../../legacy-remote-home/federation-sync-message'
import {
  mintStructuredWorkerHandle,
  mintStructuredWorkerPaneKey,
  structuredWorkerIdentities,
  structuredWorkerProcessIncarnation
} from '../../terminal-authority/structured-sessions/structured-worker-identity'
import { escalateChatWorkerError } from './chat-worker-error-escalation'
import { observeWorker } from './worker-presence-report'
import {
  endsWorkerAttempt,
  settleFailedWorkerTurn,
  turnFailureReportId
} from './worker-turn-failure-settlement'

const SESSION = testOrcaSessionId('7e3b9d15-2c4a-4f86-a0b1-5c9e2d7f3b64')
const HANDLE = mintStructuredWorkerHandle()
const PANE = mintStructuredWorkerPaneKey(SESSION)
const HOST = { kind: 'local', hostId: 'local' } as const
const FAILURE = {
  from: HANDLE,
  turnKey: 'proc-1:1000',
  requestError: {
    text: 'Provider closed before reply finished.',
    kind: 'providerResponseFailed',
    facts: { failureKind: 'providerResponseFailed', requestId: 'turn-1' }
  }
}

let db: OrchestrationDb | undefined
let rig: QueuedMessageTestRig | undefined
let lane: AcpStructuredLane | undefined

afterEach(async () => {
  lane?.dispose()
  structuredWorkerIdentities.forget(HANDLE)
  setStructuredAgentSessionHost(null)
  await rig?.dispose()
  db?.close()
  lane = rig = db = undefined
})

function seed(
  paired = false,
  stage: 'ready' | 'stopping' | 'starting' | 'agent_starting' = 'ready'
) {
  const d = (db = new OrchestrationDb(':memory:'))
  const run = d.runs.createRun({
    objective: 'review',
    coordinatorHandle: 'coord',
    coordinatorPaneKey: null
  })
  const task = d.tasks.createTask({ spec: 'review diff', runId: run.id })
  const id = paired
    ? 'dsp_remote'
    : d.workerStarts.createStartingWorkerDispatch({
        creator: { kind: 'system' },
        maxDepth: 10,
        taskId: task.id,
        startOptions: {}
      }).dispatch.id
  const inc = structuredWorkerProcessIncarnation(SESSION)
  const auth = {
    dispatchId: id,
    paneKey: PANE,
    processIncarnation: inc,
    worktreeId: HOST_TEST_LOCATION.workspaceId,
    effects: [],
    setupState: 'not_applicable' as const
  }
  if (paired) {
    const receipt = { callerFingerprint: 'p', requestId: 'r1', method: 'attach', payloadHash: 'h' }
    d.remoteAttachments.createRemoteDispatchAttachment({
      dispatchId: id,
      taskId: task.id,
      homePeerFingerprint: 'p',
      protocolVersion: 99,
      runtimeEpoch: 'e1',
      mutationReceipt: receipt
    })
    d.remoteAuthority.prepareRemoteAttachmentAuthority({
      ...auth,
      terminalHandle: HANDLE
    })
    d.remoteAttachments.recordRemoteAttachmentStage({
      dispatchId: id,
      stage,
      state: stage === 'ready' ? 'ready' : 'stop_unknown'
    })
    structuredWorkerIdentities.register({
      handle: HANDLE,
      sessionId: SESSION,
      agent: 'codex',
      paneKey: PANE,
      processIncarnation: inc,
      worktreeId: auth.worktreeId,
      hostScope: HOST
    })
  } else {
    d.workerAuthority.prepareStartingWorkerAuthority({
      ...auth,
      handle: HANDLE,
      hostScope: JSON.stringify(HOST),
      terminalOwnership: 'created'
    })
    if (stage === 'agent_starting') {
      d.workerDispatches.markWorkerStartUnknown(id, stage, 'Waiting for provider readiness')
    } else if (stage !== 'starting') {
      d.workerDispatches.markWorkerDispatchReady(id)
    }
  }
  const woken: [string, string, string | undefined][] = []
  const deps = {
    getDb: () => d,
    notify: (h: string, t: string, m?: string) => void woken.push([h, t, m]),
    isWaitingForMail: () => false
  }
  const cur = () => d.dispatches.getDispatchContextById(id)!
  const target = () =>
    paired
      ? ({
          kind: 'remote',
          attachment: d.remoteAttachments.getRemoteDispatchAttachment(id)!
        } as const)
      : ({ kind: 'local', dispatch: cur() } as const)
  const relayed = () =>
    d.relayReports.listFederationRelay({
      dispatchId: id,
      direction: 'to_home',
      afterSequence: 0
    })
  const settle = () => settleFailedWorkerTurn(d, target(), FAILURE, deps)
  const totalChanges = () => d.db.prepare('SELECT total_changes() AS n').get()
  return { d, run, task, id, deps, woken, cur, target, relayed, settle, totalChanges }
}

async function startChat(
  paired = false,
  wrap?: (f: StructuredAgentSessionRequestFailure) => StructuredAgentSessionRequestFailure,
  autoContinue = { enabled: false }
) {
  const base = seed(paired)
  const reports: Promise<void>[] = []
  rig = await createQueuedMessageTestRig({
    sessionId: SESSION,
    restartable: true,
    accountKey: () => 'fixture-payer',
    hostDeps: {
      usageLimitAutoContinue: {
        isEnabled: () => autoContinue.enabled,
        isWorkspaceAsleep: () => false,
        subscribe: () => () => {}
      },
      onRequestFailure: (f) => void reports.push(escalateChatWorkerError(wrap?.(f) ?? f, base.deps))
    }
  })
  setStructuredAgentSessionHost(rig.host)
  await rig.store.setSessionTabVisibility(SESSION, true)
  const { sessions } = rig.host.collaboratorsForTests()
  await eventually(() => expect(sessions.get(SESSION)?.child?.phase).toBe('ready'))
  const child = sessions.get(SESSION)?.child
  const sink = providerTimelineSink(rig.providerEvents())
  if (!child?.generation || !sink) {
    throw new Error('expected attached provider')
  }
  lane = new AcpStructuredLane({
    sink,
    sessionId: SESSION,
    agent: 'codex',
    agentName: 'Worker',
    generation: child.generation,
    providerSessionId: 'fixture-thread',
    dialect: OPENCODE_ACP_DIALECT,
    logger: recordingStructuredAgentSessionLogger().logger,
    onInputAccepted: () => {},
    onFailed: (r) => {
      throw new Error(r)
    }
  })
  lane.apply([{ type: 'turn.open', turn: 'work', at: NOW - 100 }])
  await sink.written?.()
  const failTurn = async (
    kind:
      | 'providerResponseFailed'
      | 'providerSafetyStopped'
      | 'contextFull'
      | 'providerUnavailable'
      | 'usageLimitReached',
    turn = 'work',
    resetsAt?: number,
    clientMessageId?: string
  ) => {
    const words = agentSessionFailureWords(
      agentSessionFailureFact(kind, resetsAt ? { usageLimit: { resetsAt } } : undefined),
      { surface: 'row' }
    )
    lane!.apply([
      ...(clientMessageId
        ? [{ type: 'input.accepted' as const, clientMessageId, requestedAt: NOW, join: { turn } }]
        : []),
      ...(turn === 'work' ? [] : [{ type: 'turn.open' as const, turn, at: NOW }]),
      { type: 'item.open', item: `f-${turn}`, join: { turn }, body: { kind: 'status', ...words } },
      { type: 'turn.end', turn, state: 'completed', outcome: 'failure', at: NOW }
    ])
    await sink.written?.()
  }
  const mail = async () => {
    await new Promise<void>((r) => setImmediate(r))
    await Promise.all(reports)
    return base.d.runDeliveries
      .getUnreadRunMailbox(base.run.id, 20, ['escalation'])
      .map((m) => JSON.parse(m.payload ?? 'null'))
  }
  return { ...base, sink, reports, failTurn, mail }
}

async function restartAfterEarlierTurn(current: QueuedMessageTestRig) {
  await current.proveStart()
  const { sessions, lifetime } = current.host.collaboratorsForTests()
  await eventually(() => expect(sessions.get(SESSION)?.child?.phase).toBe('ready'))
  const journal = current.journal()
  const identity = { provider: 'orca' as const, clientMessageId: 'earlier' }
  const options = {
    fence: sessions.get(SESSION)!.child!.fence,
    turnScope: AGENT_JOURNAL_THREAD_SCOPE
  }
  await journal.appendItem(identity, { kind: 'turn', turnId: 'earlier', state: 'running' }, options)
  await journal.appendItem(
    identity,
    { kind: 'turn', turnId: 'earlier', state: 'completed', outcome: 'success', completedAt: NOW },
    options
  )
  await current.host.serialize(SESSION, () =>
    lifetime.stopAgent(SESSION, { cause: 'evict', resting: true })
  )
  const expectedRuntimeFence = current.store.requireWritableRecord(SESSION).lease.runtimeFence
  const attach = hostTestAttachParams(expectedRuntimeFence, {
    envelope: {
      sessionId: SESSION,
      expectedRuntimeFence,
      clientOperationId: hostTestOperationId(),
      payloadFingerprint: ''
    }
  })
  expect(await current.host.attach(QUEUED_RIG_CALLER, attach)).toMatchObject({ ok: true })
}

describe('settleFailedWorkerTurn', () => {
  it.each([
    'ready',
    'starting',
    'agent_starting',
    'after idle restart',
    'third failed start',
    'retried',
    'reassigned'
  ] as const)(
    'settles only the matching undelivered task on startup expiry (%s)',
    async (scenario) => {
      const stage = scenario === 'starting' || scenario === 'agent_starting' ? scenario : 'ready'
      const w = seed(false, stage)
      const failed = scenario !== 'retried' && scenario !== 'reassigned'
      const broken = scenario === 'third failed start'
      if (broken) {
        w.d.db.prepare('UPDATE dispatch_contexts SET failure_count = 2 WHERE id = ?').run(w.id)
      }
      const failure = deferred<StructuredAgentSessionRequestFailure>()
      rig = await createQueuedMessageTestRig({
        sessionId: SESSION,
        starting: true,
        restartable: true,
        onRequestFailure: failure.resolve
      })
      setStructuredAgentSessionHost(rig.host)
      const epoch = rig.journal().cursor().epoch
      if (scenario === 'after idle restart') {
        await restartAfterEarlierTurn(rig)
      }
      const from = {
        kind: 'agent',
        senders: [],
        orchestration: {
          message: 'task',
          runId: w.run.id,
          taskId: w.task.id,
          dispatchId: scenario === 'reassigned' ? 'dsp_previous' : w.id
        }
      } as const
      const brief = rig.send('review diff', undefined, {
        internal: true,
        from,
        fence: rig.store.requireWritableRecord(SESSION).lease.runtimeFence
      })
      expect(await brief.result).toMatchObject({ ok: true })
      const { sessions, lifetime } = rig.host.collaboratorsForTests()
      await eventually(() => expect(sessions.get(SESSION)?.child?.phase).toBe('starting'))
      expect(rig.journal().cursor().epoch).toBe(epoch)
      const child = sessions.get(SESSION)!.child!
      lifetime.expireStartup({ sessionId: SESSION, attemptId: 'start', child })
      const refused = await failure.promise
      if (scenario === 'retried') {
        const fence = rig.store.requireWritableRecord(SESSION).lease.runtimeFence
        const next = await rig.workingSend({ internal: true, from, fence })
        await rig.settleAccepted(next, 'retry')
      }
      await escalateChatWorkerError(refused, w.deps)
      const submission = await rig.submission(brief.id)
      expect(submission?.rejection?.kind).toBe('hostStopped')
      expect(submission?.handedOverAt).toBeUndefined()
      if (scenario === 'starting') {
        expect(w.cur().status).toBe('pending')
        expect(w.d.workerDispatches.getWorkerDispatch(w.id)?.state).toBe('starting')
        w.d.workerDispatches.failWorkerStart(w.id, 'dispatch_input', 'Provider startup expired')
      }
      expect(w.cur()).toMatchObject(
        broken
          ? { status: 'circuit_broken', failure_count: 3 }
          : failed
            ? { status: 'failed', failure_count: 1 }
            : { status: 'dispatched', failure_count: 0 }
      )
      expect(w.d.workerDispatches.getWorkerDispatch(w.id)?.state).toBe(failed ? 'failed' : 'ready')
      expect(w.d.tasks.getTask(w.task.id)?.status).toBe(failed ? 'failed' : 'dispatched')
      expect(w.d.runDeliveries.getUnreadRunMailbox(w.run.id, 20, ['escalation'])).toHaveLength(
        failed ? 1 : 0
      )
    }
  )

  it('settles local & paired failures idempotently with dock facts, wake id, and refusal guards', () => {
    expect(endsWorkerAttempt({ kind: 'providerResponseFailed' })).toBe(true)
    for (const kind of ['usageLimitReached', 'providerUnavailable', 'cancelled', undefined]) {
      expect(endsWorkerAttempt({ kind })).toBe(false)
    }
    const replayZeroWrites = (w: ReturnType<typeof seed>) => {
      const writes = w.totalChanges()
      const exec = vi.spyOn(w.d.db, 'exec')
      for (let i = 0; i < 100; i++) {
        expect(w.settle()).toBe('settled')
      }
      expect(w.totalChanges()).toEqual(writes)
      expect(exec).not.toHaveBeenCalled()
    }
    const w = seed()
    observeWorker(w.d, w.target(), { presence: 'working' }, w.deps)
    const before = readWorkerPresence(w.d, w.id)
    expect(w.settle()).toBe('settled')
    expect([
      w.cur().status,
      w.d.workerDispatches.getWorkerDispatch(w.id)?.state,
      w.d.tasks.getTask(w.task.id)?.status
    ]).toEqual(['failed', 'failed', 'failed'])
    expect(readWorkerPresence(w.d, w.id)).toEqual(before)
    const msg = w.d.inbox.getMessageById(turnFailureReportId(w.id, FAILURE.turnKey))!
    expect(msg.body).toContain('Its Dispatch is closed as failed.')
    expect(w.woken).toEqual([[msg.to_handle, 'escalation', msg.id]])
    expect(JSON.parse(w.cur().last_failure!).completedAt).toBe(JSON.parse(msg.payload!).failedAt)
    expect(
      w.d.db
        .prepare('SELECT report_id, reason FROM worker_dock_facts WHERE dispatch_id = ?')
        .get(w.id)
    ).toEqual({ report_id: msg.id, reason: msg.body.slice(0, 512) })
    replayZeroWrites(w)
    w.d.close()

    const p = seed(true, 'ready')
    expect(p.settle()).toBe('settled')
    replayZeroWrites(p)
    const [relayed] = p.relayed()
    expect(relayed).toMatchObject({
      kind: 'worker_done',
      message_id: turnFailureReportId('dsp_remote', FAILURE.turnKey)
    })
    expect(
      parseFederatedLifecycle(
        JSON.parse(relayed!.payload),
        relayed!.message_id,
        'dsp_remote',
        p.task.id
      )
    ).toMatchObject({ kind: 'worker_report', outcome: 'failed' })
    p.d.close()

    const check = (mutate: (x: ReturnType<typeof seed>) => void, want: string) => {
      const s = seed()
      mutate(s)
      expect(s.settle()).toBe(want)
      s.d.close()
    }
    check(
      (x) =>
        x.d.db
          .prepare("UPDATE worker_dispatches SET state = 'stopping' WHERE dispatch_id = ?")
          .run(x.id),
      'refused'
    )
    check(
      (x) => void vi.spyOn(x.d.dispatchLookup, 'hasOpenHelperDispatch').mockReturnValue(true),
      'refused'
    )
    check((x) => {
      vi.spyOn(console, 'warn').mockImplementation(() => {})
      vi.spyOn(x.d.messages, 'insertMessage').mockImplementation(() => {
        throw new Error('disk full')
      })
    }, 'failed')
    const rStop = seed(true, 'stopping')
    expect([rStop.settle(), rStop.relayed()]).toEqual(['refused', []])
  })

  it.each([
    ['local', 'providerSafetyStopped', false],
    ['paired', 'providerSafetyStopped', true],
    ['local', 'contextFull', false],
    ['paired', 'contextFull', true]
  ] as const)('fails the Dispatch of a %s worker ended by %s', async (_, kind, paired) => {
    const w = await startChat(paired)
    await w.failTurn(kind)
    const mail = await w.mail()
    const failed = { failureKind: kind, outcome: 'failed' }
    if (!paired) {
      expect(mail).toMatchObject([failed])
      expect(w.cur().status).toBe('failed')
      return
    }
    const [relayed] = w.relayed()
    const report = parseFederatedLifecycle(
      parseRelayedMessage(relayed!.payload),
      relayed!.message_id,
      w.id,
      w.task.id
    )
    expect(report).toMatchObject({ kind: 'worker_report', outcome: 'failed' })
    expect('result' in report && JSON.parse(report.result)).toMatchObject({
      provenance: 'turn_failure',
      ...failed
    })
  })

  it('queues one remote quota escalation before output drains, including after a rolled-back enqueue', async () => {
    let failure: StructuredAgentSessionRequestFailure | undefined
    const pending = vi.fn(() => true)
    const w = await startChat(true, (request) => {
      failure = { ...request, capturePendingOutput: () => pending }
      return failure
    })
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    vi.spyOn(w.d.relayQueue, 'enqueueFederationRelay').mockImplementationOnce(() => {
      throw new Error('disk full')
    })
    await w.failTurn('usageLimitReached')
    await w.mail()
    expect(pending).toHaveBeenCalledTimes(1)
    expect(w.relayed()).toEqual([])
    await escalateChatWorkerError(failure!, w.deps)
    await escalateChatWorkerError(failure!, w.deps)
    expect(w.relayed()).toMatchObject([{ kind: 'escalation' }])
    expect(w.relayed()[0]?.payload).toContain('usageLimitReached')
    expect(w.target()).toMatchObject({ attachment: { state: 'ready' } })
  })

  it.each(['within-deadline', 'earlier-account', 'late-write'] as const)(
    'reports a worker quota stop once on %s without sending a second escalation',
    async (mode) => {
      const w = await startChat(false, undefined, { enabled: true })
      const [resetRead, entered] = [deferred<void>(), deferred<void>()]
      const [resetsAt, turnItemId] = [NOW + 60_000, lane!.turnItemId('work')]
      rig!.host.deps.adapter.usageLimitResetRead = (id, turn) =>
        id === SESSION && turn === turnItemId
          ? (entered.resolve(undefined), resetRead.promise)
          : undefined
      const fill = async () => {
        const fact = agentSessionFailureFact('usageLimitReached', {
          usageLimit: { window: 'weekly', resetsAt }
        })
        const body = {
          kind: 'status' as const,
          ...agentSessionFailureWords(fact, { surface: 'row' })
        }
        lane!.apply([{ type: 'item.update', item: 'f-work', join: { turn: 'work' }, body }])
        await w.sink.written?.()
      }
      await w.failTurn('usageLimitReached')
      await entered.promise
      expect(await rig!.host.usageLimitContinue.disposition(SESSION, 'other-turn')).toBe('ended')
      const earlier = resetsAt - 30_000
      if (mode === 'earlier-account') {
        rig!.host.deps.usageLimitAutoContinue!.earliestSwitchResetAt = () => earlier
      }
      if (mode !== 'late-write') {
        await fill()
      }
      resetRead.resolve(undefined)
      const escalations = await w.mail()
      expect(escalations).toHaveLength(1)
      if (mode !== 'late-write') {
        const iso = new Date(resetsAt).toISOString()
        expect(escalations[0]).toMatchObject({
          orcaContinues: true,
          resetsAt: iso,
          continuesAt: mode === 'earlier-account' ? new Date(earlier).toISOString() : iso
        })
      } else {
        expect(escalations[0]).not.toHaveProperty('orcaContinues')
        await fill()
        const { journal } = await rig!.host.conversation(SESSION)
        expect([(await journal.reads.usageLimitCut())?.resetsAt, (await w.mail()).length]).toEqual([
          resetsAt,
          1
        ])
      }
    }
  )

  it.each(['new generation', 'closed attachment', 'reassigned attachment', 'accepted move'])(
    'discards a remote quota escalation on %s',
    async (change) => {
      const entered = deferred<void>()
      const resume = deferred<void>()
      const w = await startChat(true, (request) => ({
        ...request,
        read: async () => {
          const snapshot = await request.read()
          if (change === 'new generation') {
            entered.resolve(undefined)
            await resume.promise
          }
          return snapshot
        }
      }))
      vi.spyOn(rig!.host.usageLimitContinue, 'awaitLimitSwitch').mockImplementation(async () => {
        entered.resolve(undefined)
        await resume.promise
        return change === 'accepted move' ? 'moved' : 'stays'
      })
      try {
        await w.failTurn('usageLimitReached')
        await entered.promise
        if (change === 'new generation') {
          observeWorker(w.d, w.target(), { presence: 'working' }, w.deps)
        } else if (change === 'closed attachment') {
          w.d.remoteAttachments.recordRemoteAttachmentStage({
            dispatchId: w.id,
            state: 'stopped',
            stage: 'closed'
          })
        } else if (change === 'reassigned attachment') {
          w.d.db
            .prepare('UPDATE remote_dispatch_attachments SET dispatch_id = ? WHERE dispatch_id = ?')
            .run('dsp_reassigned', w.id)
        }
      } finally {
        resume.resolve(undefined)
      }
      await w.mail()
      expect(w.relayed()).toEqual([])
      expect(
        w.d.relayReports.listFederationRelay({
          dispatchId: 'dsp_reassigned',
          direction: 'to_home',
          afterSequence: 0
        })
      ).toEqual([])
    }
  )
})
