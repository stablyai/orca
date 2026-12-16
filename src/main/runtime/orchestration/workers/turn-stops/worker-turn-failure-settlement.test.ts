import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { agentSessionFailureFact } from '../../../../../shared/agent-session/failures/agent-session-failure'
import { agentSessionFailureWords } from '../../../../../shared/agent-session/failures/agent-session-failure-words'
import { testOrcaSessionId } from '../../../../../shared/agent-session/identity/orca-session-address-test-fixture'
import { OPENCODE_ACP_DIALECT } from '../../../../acp/acp-dialects/opencode-dialect'
import { AcpStructuredLane } from '../../../../acp/journal/acp-structured-lane'
import { deferred } from '../../../../acp/process/testing/acp-scripted-agent.test-support'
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
import { reportWorkerStopsAcrossRestart } from './restart-worker-stop-report'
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

function seed(paired = false, stage: 'ready' | 'stopping' = 'ready', filename = ':memory:') {
  const d = (db = new OrchestrationDb(filename))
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
    d.prepareRemoteAttachmentAuthority({
      ...auth,
      terminalHandle: HANDLE,
      terminalOwnership: 'created',
      hostScope: JSON.stringify(HOST)
    })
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
    d.markWorkerDispatchReady(id)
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
  wrap?: (f: StructuredAgentSessionRequestFailure) => StructuredAgentSessionRequestFailure | null,
  filename?: string,
  restartCase?: 'before-assignment' | 'assigned'
) {
  const preAssignmentQuota = restartCase === 'before-assignment'
  const base = preAssignmentQuota ? undefined : seed(paired, 'ready', filename)
  const reports: Promise<void>[] = []
  rig = await createQueuedMessageTestRig({
    sessionId: SESSION,
    restartable: true,
    hostDeps: {
      onRequestFailure: (f) => {
        const failure = wrap ? wrap(f) : f
        if (failure && base) {
          reports.push(escalateChatWorkerError(failure, base.deps))
        }
      }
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
  if (restartCase === 'assigned' && base) {
    const send = rig.send('Review the diff.', undefined, {
      internal: true,
      from: {
        kind: 'agent',
        senders: [],
        orchestration: {
          message: 'task',
          runId: base.run.id,
          taskId: base.task.id,
          dispatchId: base.id
        }
      }
    })
    expect(await send.result).toMatchObject({ ok: true })
    await rig.settleAccepted(send.id, send.id)
    lane.apply([
      {
        type: 'input.accepted',
        clientMessageId: send.id,
        requestedAt: NOW - 100,
        join: { turn: 'work' }
      }
    ])
  }
  lane.apply([{ type: 'turn.open', turn: 'work', at: NOW - 100 }])
  await sink.written?.()
  const failTurn = async (
    kind: 'providerResponseFailed' | 'providerUnavailable' | 'usageLimitReached',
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
  if (preAssignmentQuota) {
    await failTurn('usageLimitReached')
  }
  const worker = base ?? seed(paired, 'ready', filename)
  const mail = async () => {
    await new Promise<void>((r) => setImmediate(r))
    await Promise.all(reports)
    return worker.d
      .getUnreadRunMailbox(worker.run.id, 20, ['escalation'])
      .map((m) => JSON.parse(m.payload ?? 'null'))
  }
  return { ...worker, sink, reports, failTurn, mail }
}

describe('settleFailedWorkerTurn', () => {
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

  it.each([
    { paired: false, preAssignment: false },
    { paired: true, preAssignment: false },
    { paired: false, preAssignment: true },
    { paired: true, preAssignment: true }
  ])(
    'recovers only assigned quota stops after restart (paired: $paired, pre-assignment: $preAssignment)',
    async ({ paired, preAssignment }) => {
      const folder = mkdtempSync(join(tmpdir(), 'orca-quota-replay-'))
      const file = join(folder, 'orchestration.db')
      try {
        const w = await startChat(
          paired,
          () => null,
          file,
          preAssignment ? 'before-assignment' : 'assigned'
        )
        if (!preAssignment) {
          await w.failTurn('usageLimitReached')
        }
        expect(await w.mail()).toEqual([])
        expect(w.relayed()).toEqual([])
        expect(readWorkerPresence(w.d, w.id)).toBeNull()
        const cut = await rig!.journal().reads.usageLimitCut()
        expect(cut?.turnItemId).toBeTruthy()

        await rig!.crashRestartHostFromDisk()
        const host = rig!.host
        setStructuredAgentSessionHost(host)
        structuredWorkerIdentities.forget(HANDLE)
        w.d.close()
        const reopened = (db = new OrchestrationDb(file))
        const start = () =>
          reportWorkerStopsAcrossRestart({
            db: reopened,
            reportDeps: { ...w.deps, getDb: () => reopened },
            reportRestingPane: async () => {},
            reportUnconfirmedStart: async () => {},
            chats: {
              cutByLastRun: new Set(),
              lineageRoot: (id) => id,
              open: host.conversation,
              lastOutput: () => undefined,
              offeredCuts: () => host.restartResume.offeredCuts(),
              cutOf: (id, cuts) => host.restartResume.cutOf(id, cuts)
            }
          })
        const mail = () =>
          paired
            ? reopened.listFederationRelay({
                dispatchId: w.id,
                direction: 'to_home',
                afterSequence: 0
              })
            : reopened.getUnreadRunMailbox(w.run.id, 20, ['escalation'])
        await start()
        const first = mail()
        if (preAssignment) {
          await start()
          expect(first).toEqual([])
          expect(mail()).toEqual([])
          expect(readWorkerPresence(reopened, w.id)).toBeNull()
          expect(w.woken).toEqual([])
          return
        }
        expect(first).toHaveLength(1)
        const envelope = JSON.parse(first[0]!.payload!)
        expect(paired ? JSON.parse(envelope.payload) : envelope).toMatchObject({
          dispatchId: w.id,
          failureKind: 'usageLimitReached',
          requestId: cut!.turnItemId
        })
        expect(readWorkerPresence(reopened, w.id)?.fence).toBe(
          `request:${SESSION}:turn:${cut!.turnItemId}`
        )
        await start()
        expect(mail()).toEqual(first)
        expect(w.woken).toHaveLength(paired ? 0 : 1)
      } finally {
        db?.close()
        db = undefined
        rmSync(folder, { recursive: true, force: true })
      }
    }
  )

  it('queues one remote quota escalation before output drains, including after a rolled-back enqueue', async () => {
    let failure: StructuredAgentSessionRequestFailure | undefined
    const pending = vi.fn(() => true)
    const w = await startChat(true, (request) => {
      failure = { ...request, capturePendingOutput: () => pending }
      return failure
    })
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    vi.spyOn(w.d, 'enqueueFederationRelay').mockImplementationOnce(() => {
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
          w.d.recordRemoteAttachmentStage({ dispatchId: w.id, state: 'stopped', stage: 'closed' })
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
        w.d.listFederationRelay({
          dispatchId: 'dsp_reassigned',
          direction: 'to_home',
          afterSequence: 0
        })
      ).toEqual([])
    }
  )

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
