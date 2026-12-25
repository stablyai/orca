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
  QUEUED_RIG_CALLER,
  type QueuedMessageTestRig
} from '../../../../native-chat/agent-session-wire/host/testing/structured-agent-session-queued-message-rig.test-fixture'
import { usageLimitContinueMutation } from '../../../../native-chat/agent-session-wire/recovery/structured-agent-session-usage-limit-continue-message'
import type { AutomaticSwitchAdapter } from '../../../../providers/accounts/automatic-switch-adapter'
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

function seed(paired = false, stage: 'ready' | 'stopping' = 'ready') {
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
  wrap?: (f: StructuredAgentSessionRequestFailure) => StructuredAgentSessionRequestFailure,
  autoContinue: { enabled: boolean; switch?: AutomaticSwitchAdapter['switch'] } = { enabled: false }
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
        ...(autoContinue.switch
          ? {
              isAccountSwitchingEnabled: () => true,
              isAutomaticAccountSwitchingOn: () => true,
              automaticSwitchAdapters: new Map([
                [
                  'codex' as const,
                  {
                    provider: 'codex' as const,
                    label: 'Codex',
                    after: () => 0,
                    idle: () => true,
                    stateKey: () => 'same',
                    switch: autoContinue.switch
                  }
                ]
              ])
            }
          : {}),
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
    kind: 'providerResponseFailed' | 'providerUnavailable' | 'usageLimitReached',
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
    return base.d
      .getUnreadRunMailbox(base.run.id, 20, ['escalation'])
      .map((m) => JSON.parse(m.payload ?? 'null'))
  }
  return { ...base, sink, reports, failTurn, mail }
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

  it('reports the scheduled continue with switching off while an older sweep finishes', async () => {
    const w = await startChat(false, undefined, { enabled: true })
    const { host } = rig!
    const { clientDelivery } = host.collaboratorsForTests()
    const reading = Promise.withResolvers<void>()
    const release = Promise.withResolvers<void>()
    const read = clientDelivery.readUsageLimitCut.bind(clientDelivery)
    vi.spyOn(clientDelivery, 'readUsageLimitCut').mockImplementationOnce(async (...args) => {
      const before = await read(...args)
      reading.resolve()
      await release.promise
      return before
    })
    const { disposition } = host.usageLimitContinue
    vi.spyOn(host.usageLimitContinue, 'disposition').mockImplementationOnce((...args) => {
      const pending = disposition(...args)
      release.resolve()
      return pending
    })
    const sweep = host.usageLimitContinue.tick()
    try {
      await reading.promise
      const resetsAt = NOW + 60_000
      await w.failTurn('usageLimitReached', 'work', resetsAt)
      expect(await w.mail()).toMatchObject([
        { orcaContinues: true, continuesAt: new Date(resetsAt).toISOString() }
      ])
    } finally {
      release.resolve()
      await sweep
    }
  })

  it('tells the coordinator why a limited chat worker could not switch accounts', async () => {
    const w = await startChat(false, undefined, {
      enabled: true,
      switch: async ({ stop }) => stop?.('timeout')
    })
    await w.failTurn('usageLimitReached', 'work', NOW + 60_000)
    await rig!.host.usageLimitContinue.tick()
    expect(await w.mail()).toMatchObject([
      { error: "The worker reached its usage limit. Couldn't switch accounts." }
    ])
  })

  it('keeps paired auto-retries quiet until the limit or worker activity changes', async () => {
    const autoContinue = { enabled: true }
    const w = await startChat(true, undefined, autoContinue)
    const current = rig!
    const journal = current.host.collaboratorsForTests().sessions.get(SESSION)!.journal!
    const resetsAt = NOW + 60_000
    const escalations = () => w.relayed().filter(({ kind }) => kind === 'escalation')
    await w.failTurn('usageLimitReached', 'work', resetsAt)
    await w.mail()
    expect(escalations()).toHaveLength(1)
    expect(escalations()[0]?.payload).toContain('orcaContinues')

    for (const [index, nextReset] of [
      resetsAt,
      resetsAt,
      resetsAt,
      resetsAt + 60_000,
      resetsAt + 60_000
    ].entries()) {
      const cut = (await journal.reads.usageLimitCut())!
      const mutation = await usageLimitContinueMutation({
        sessionId: SESSION,
        cut,
        at: NOW + index,
        expectedRuntimeFence: current.store.requireWritableRecord(SESSION).lease.runtimeFence
      })
      expect(await current.host.send(QUEUED_RIG_CALLER, mutation)).toMatchObject({ ok: true })
      const id = mutation.envelope.clientOperationId
      await current.settleAccepted(id, id)
      if (index === 1) {
        w.d.enqueueFederationRelay({
          dispatchId: w.id,
          direction: 'to_home',
          kind: 'status',
          payload: '{}'
        })
      }
      if (index === 2) {
        w.d.insertMessage({ from: 'coord', to: `dispatch:${w.id}`, subject: 'New work' })
      }
      if (index === 4) {
        autoContinue.enabled = false
      }
      await w.failTurn('usageLimitReached', `retry-${index}`, nextReset, id)
      await w.mail()
      expect(escalations()).toHaveLength(index + 1)
    }
    expect(escalations().at(-1)?.payload).not.toContain('orcaContinues')
  })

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
