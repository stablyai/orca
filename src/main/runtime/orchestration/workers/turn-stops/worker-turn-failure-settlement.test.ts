import { afterEach, describe, expect, it, vi } from 'vitest'
import { agentSessionFailureFact } from '../../../../../shared/agent-session/failures/agent-session-failure'
import { agentSessionFailureWords } from '../../../../../shared/agent-session/failures/agent-session-failure-words'
import { testOrcaSessionId } from '../../../../../shared/agent-session/identity/orca-session-address-test-fixture'
import { AGENT_JOURNAL_THREAD_SCOPE } from '../../../../../shared/agent-session/journal/agent-session-journal-types'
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
import { parseFederatedLifecycle } from '../../legacy-remote-home/federation-sync-message'
import {
  mintStructuredWorkerHandle,
  mintStructuredWorkerPaneKey,
  structuredWorkerIdentities,
  structuredWorkerProcessIncarnation
} from '../../terminal-authority/structured-sessions/structured-worker-identity'
import { escalateChatWorkerError } from './chat-worker-error-escalation'
import { observeChatWorkerWorking } from './chat-worker-turn-stops'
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

function seed(paired = false, stage: 'ready' | 'stopping' | 'agent_starting' = 'ready') {
  const d = (db = new OrchestrationDb(':memory:'))
  const run = d.createRun({
    objective: 'review',
    coordinatorHandle: 'coord',
    coordinatorPaneKey: null
  })
  const task = d.createTask({ spec: 'review diff', runId: run.id })
  const id = paired
    ? 'dsp_remote'
    : d.createStartingWorkerDispatch({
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
    d.createRemoteDispatchAttachment({
      dispatchId: id,
      taskId: task.id,
      homePeerFingerprint: 'p',
      protocolVersion: 99,
      runtimeEpoch: 'e1',
      mutationReceipt: receipt
    })
    d.prepareRemoteAttachmentAuthority({ ...auth, terminalHandle: HANDLE })
    d.recordRemoteAttachmentStage({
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
    d.prepareStartingWorkerAuthority({
      ...auth,
      handle: HANDLE,
      hostScope: JSON.stringify(HOST),
      terminalOwnership: 'created'
    })
    if (stage === 'agent_starting') {
      d.markWorkerStartUnknown(id, stage, 'Waiting for provider readiness')
    } else {
      d.markWorkerDispatchReady(id)
    }
  }
  const woken: [string, string, string | undefined][] = []
  const deps = {
    getDb: () => d,
    notify: (h: string, t: string, m?: string) => void woken.push([h, t, m]),
    isWaitingForMail: () => false
  }
  const cur = () => d.getDispatchContextById(id)!
  const target = () =>
    paired
      ? ({ kind: 'remote', attachment: d.getRemoteDispatchAttachment(id)! } as const)
      : ({ kind: 'local', dispatch: cur() } as const)
  const relayed = () =>
    d.listFederationRelay({ dispatchId: id, direction: 'to_home', afterSequence: 0 })
  const settle = () => settleFailedWorkerTurn(d, target(), FAILURE, deps)
  const totalChanges = () => d.db.prepare('SELECT total_changes() AS n').get()
  return { d, run, task, id, deps, woken, cur, target, relayed, settle, totalChanges }
}

async function startChat(
  paired = false,
  wrap?: (f: StructuredAgentSessionRequestFailure) => StructuredAgentSessionRequestFailure
) {
  const base = seed(paired)
  const reports: Promise<void>[] = []
  rig = await createQueuedMessageTestRig({
    sessionId: SESSION,
    restartable: true,
    hostDeps: {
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
    kind: 'providerResponseFailed' | 'providerUnavailable',
    turn = 'work'
  ) => {
    const words = agentSessionFailureWords(agentSessionFailureFact(kind), { surface: 'row' })
    lane!.apply([
      ...(turn === 'work' ? [] : [{ type: 'turn.open' as const, turn, at: NOW }]),
      { type: 'item.open', item: `f-${turn}`, join: { turn }, body: { kind: 'status', ...words } },
      { type: 'turn.end', turn, state: 'completed', outcome: 'failure', at: NOW }
    ])
    await sink.written?.()
  }
  const mail = async () => {
    await new Promise<void>((r) => setImmediate(r))
    await Promise.all(reports)
    return base.d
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
  it.each(['ready', 'agent_starting', 'after idle restart', 'retried', 'reassigned'] as const)(
    'settles only the matching undelivered task on startup expiry (%s)',
    async (scenario) => {
      const w = seed(false, scenario === 'agent_starting' ? scenario : 'ready')
      const failed = scenario !== 'retried' && scenario !== 'reassigned'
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
      expect(w.cur().status).toBe(failed ? 'failed' : 'dispatched')
      expect(w.d.getWorkerDispatch(w.id)?.state).toBe(failed ? 'failed' : 'ready')
      expect(w.d.getTask(w.task.id)?.status).toBe(failed ? 'failed' : 'dispatched')
      expect(w.d.getUnreadRunMailbox(w.run.id, 20, ['escalation'])).toHaveLength(failed ? 1 : 0)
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
      w.d.getWorkerDispatch(w.id)?.state,
      w.d.getTask(w.task.id)?.status
    ]).toEqual(['failed', 'failed', 'failed'])
    expect(readWorkerPresence(w.d, w.id)).toEqual(before)
    const msg = w.d.getMessageById(turnFailureReportId(w.id, FAILURE.turnKey))!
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
    check((x) => void vi.spyOn(x.d, 'hasOpenHelperDispatch').mockReturnValue(true), 'refused')
    check((x) => {
      vi.spyOn(console, 'warn').mockImplementation(() => {})
      vi.spyOn(x.d, 'insertMessage').mockImplementation(() => {
        throw new Error('disk full')
      })
    }, 'failed')
    const rStop = seed(true, 'stopping')
    expect([rStop.settle(), rStop.relayed()]).toEqual(['refused', []])
  })

  it.each([false, true])(
    'skips superseded chat failures and settles current ones end to end (paired: %s)',
    async (paired) => {
      const reading = deferred<void>()
      const resume = deferred<void>()
      let hold = true
      const w = await startChat(paired, (f) => {
        if (!hold) {
          return f
        }
        hold = false
        return {
          ...f,
          read: async () => {
            const snap = await f.read()
            reading.resolve(undefined)
            await resume.promise
            return snap
          }
        }
      })
      observeChatWorkerWorking(SESSION, w.deps)
      try {
        await w.failTurn('providerResponseFailed')
        await reading.promise
        if (paired) {
          lane!.apply([{ type: 'turn.open', turn: 'next', at: NOW }])
          await w.sink.written?.()
        } else {
          await w.failTurn('providerUnavailable', 'next')
          await w.reports[1]
          expect(readWorkerPresence(w.d, w.id)?.fence).toMatch(/^request:/)
        }
      } finally {
        resume.resolve(undefined)
      }
      const before = await w.mail()
      if (paired) {
        expect(w.relayed()).toEqual([])
      } else {
        expect(before).toMatchObject([{ failureKind: 'providerUnavailable' }])
        expect(w.cur().status).toBe('dispatched')
      }
      if (!paired) {
        const fenceBefore = readWorkerPresence(w.d, w.id)?.fence
        const failInsert = vi.spyOn(w.d, 'insertMessage').mockImplementationOnce(() => {
          throw Object.assign(new Error('disk full'), { code: 'ERR_SQLITE_ERROR', errcode: 13 })
        })
        vi.spyOn(console, 'warn').mockImplementation(() => {})
        await w.failTurn('providerResponseFailed', 'disk-err')
        expect(await w.mail()).toHaveLength(before.length)
        expect([w.cur().status, readWorkerPresence(w.d, w.id)?.fence]).toEqual([
          'dispatched',
          fenceBefore
        ])
        failInsert.mockRestore()
      }
      await w.failTurn('providerResponseFailed', 'final')
      const after = await w.mail()
      if (paired) {
        expect(w.relayed()).toMatchObject([{ kind: 'worker_done' }])
      } else {
        expect(after.at(-1)).toMatchObject({
          dispatchId: w.id,
          failureKind: 'providerResponseFailed',
          outcome: 'failed'
        })
        expect([w.cur().status, w.d.getTask(w.task.id)?.status]).toEqual(['failed', 'failed'])
      }
    }
  )
})
