import { afterEach, describe, expect, it, vi } from 'vitest'
import type { HandlerContext } from '../../../../../../cli/dispatch/dispatch'
import { ORCHESTRATION_DISPATCH_INSPECTION_HANDLERS } from '../../../../../../cli/orchestration/dispatches/dispatch-handlers'
import { eraseRpcMethods, isStreamingMethod, type RpcContext } from '../../../core'
import { OrcaRuntimeService } from '../../../../orca-runtime'
import { OrchestrationDb } from '../../../../orchestration/db/orchestration-db'
import { buildDispatchPreamble } from '../../../../orchestration/workers/launch/worker-dispatch-preamble'
import { peerCoordinatorCaller } from '../../../../orchestration/addressing/orchestration-caller-identity'
import { ORCHESTRATION_METHODS } from '../orchestration'
import { COORDINATOR_PANE_KEY } from '../rpc-test-harness'
import { parseOrcaSessionAddress } from '../../../../../../shared/agent-session/identity/orca-session-address'

type BriefResult = {
  dispatchId: string
  taskId: string
  fetchedAt: string | null
  preamble: string
}

function readBriefResult(value: unknown): BriefResult {
  if (
    typeof value !== 'object' ||
    value === null ||
    !('dispatchId' in value) ||
    typeof value.dispatchId !== 'string' ||
    !('taskId' in value) ||
    typeof value.taskId !== 'string' ||
    !('fetchedAt' in value) ||
    (value.fetchedAt !== null && typeof value.fetchedAt !== 'string') ||
    !('preamble' in value) ||
    typeof value.preamble !== 'string'
  ) {
    throw new Error('Expected orchestration.brief receipt')
  }
  return {
    dispatchId: value.dispatchId,
    taskId: value.taskId,
    fetchedAt: value.fetchedAt,
    preamble: value.preamble
  }
}

async function callBrief(params: Record<string, unknown>, ctx: RpcContext): Promise<BriefResult> {
  const method = eraseRpcMethods(ORCHESTRATION_METHODS).find(
    (entry) => entry.name === 'orchestration.brief'
  )
  if (!method || isStreamingMethod(method)) {
    throw new Error('Expected orchestration.brief method')
  }
  const parsed = method.params ? method.params.parse(params) : params
  return readBriefResult(await method.handler(parsed, ctx))
}

describe('orchestration.brief RPC and CLI command', () => {
  const openDbs: OrchestrationDb[] = []

  afterEach(() => {
    vi.restoreAllMocks()
    while (openDbs.length > 0) {
      openDbs.pop()?.close()
    }
  })

  function setupFixture() {
    const db = new OrchestrationDb(':memory:')
    openDbs.push(db)
    const runtime = new OrcaRuntimeService(null)
    runtime.setOrchestrationDb(db)
    const run = db.createRun({
      objective: 'Brief test run',
      coordinatorHandle: 'term_coord',
      coordinatorPaneKey: COORDINATOR_PANE_KEY
    })
    const started = db.createStartingWorkerDispatch({
      creator: { kind: 'terminal', handle: 'term_coord', paneKey: COORDINATOR_PANE_KEY },
      maxDepth: 4,
      taskSpec: 'Ship the Windows worker delivery fix with tests.',
      taskRunId: run.id,
      startOptions: { agent: 'codex' },
      runtimeEpoch: 'epoch_1'
    })
    const { task, dispatch } = started
    db.prepareStartingWorkerAuthority({
      dispatchId: dispatch.id,
      handle: 'term_worker',
      paneKey: 'tab_w:leaf_w',
      processIncarnation: 'inc_1',
      worktreeId: 'repo_1::C:\\Users\\alice\\repo',
      effects: [],
      setupState: 'not_applicable',
      terminalOwnership: 'created'
    })
    vi.spyOn(runtime, 'getTerminalOrchestrationCliTarget').mockReturnValue({
      cliCommand: 'orca',
      runsOnNativeWindows: true,
      runsInAntigravity: false
    })
    vi.spyOn(runtime, 'getTerminalPaneKey').mockImplementation((handle) => {
      if (handle === 'term_worker') {
        return 'tab_w:leaf_w'
      }
      if (handle === 'term_coord') {
        return COORDINATOR_PANE_KEY
      }
      if (handle === 'term_foreign') {
        return 'tab_f:leaf_f'
      }
      return null
    })
    return { db, runtime, run, task, dispatch }
  }

  it('prints the exact same text the old path pasted and stamps brief_fetched_at for the assigned worker', async () => {
    const { db, runtime, task, dispatch } = setupFixture()
    const extraSpec = 'Earlier worker left partial notes in NOTES.md.'
    const baseDrift = {
      base: 'origin/main',
      behind: 3,
      recentSubjects: ['feat: one', 'fix: two']
    }
    const gateContext =
      '\n\n--- DECISION GATE RESOLVED ---\nQuestion: Proceed?\nResolution: Yes\n\n---\n'
    db.recordDispatchBriefContext(dispatch.id, { extraSpec, baseDrift, gateContext })

    const expectedPreamble =
      buildDispatchPreamble({
        canDispatchSubWorkers: dispatch.depth < runtime.getNestedWorkerMaxDepth(),
        taskId: task.id,
        dispatchId: dispatch.id,
        taskSpec: `${task.spec}\n\n${extraSpec}`,
        coordinatorHandle: 'term_coord',
        workerHandle: 'term_worker',
        devMode: false,
        cliCommand: 'orca',
        runsOnNativeWindows: true,
        runsInAntigravity: false,
        baseDrift,
        unreadMail: false
      }) + gateContext

    expect(db.getDispatchContextById(dispatch.id)?.brief_fetched_at).toBeNull()

    const workerCtx: RpcContext = {
      runtime,
      orchestrationCompatibilityEvidence: {
        terminalHandle: 'term_worker',
        paneKey: 'tab_w:leaf_w'
      }
    }
    const result = await callBrief({ dispatch: dispatch.id, devMode: false }, workerCtx)

    expect(result.dispatchId).toBe(dispatch.id)
    expect(result.taskId).toBe(task.id)
    expect(result.preamble).toBe(expectedPreamble)
    expect(result.fetchedAt).toEqual(expect.any(String))
    expect(db.getDispatchContextById(dispatch.id)?.brief_fetched_at).toBe(result.fetchedAt)

    // Calling brief again is idempotent and preserves the first brief_fetched_at timestamp.
    const second = await callBrief({ dispatch: dispatch.id, devMode: false }, workerCtx)
    expect(second.fetchedAt).toBe(result.fetchedAt)
    expect(second.preamble).toBe(expectedPreamble)

    // CLI handler prints raw preamble verbatim when --json is not set.
    const logSpy = vi.spyOn(console, 'log').mockImplementation(() => undefined)
    const cliHandler = ORCHESTRATION_DISPATCH_INSPECTION_HANDLERS['orchestration brief']
    const cliClient: Pick<HandlerContext['client'], 'call'> = {
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test stub returns the exact typed RuntimeRpcSuccess for orchestration.brief.
      call: (async (method: string, params: Record<string, unknown>) =>
        method === 'orchestration.brief'
          ? { id: 'req_1', ok: true, result: await callBrief(params, workerCtx) }
          : undefined) as HandlerContext['client']['call']
    }
    await cliHandler({
      flags: new Map([['dispatch', dispatch.id]]),
      json: false,
      cwd: process.cwd(),
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: orchestration brief handler reads only client.call.
      client: cliClient as HandlerContext['client']
    })
    expect(logSpy).toHaveBeenCalledWith(expectedPreamble)
  })

  it('allows the owning coordinator to read without stamping brief_fetched_at', async () => {
    const { db, runtime, dispatch } = setupFixture()
    const coordCtx: RpcContext = {
      runtime,
      orchestrationCompatibilityEvidence: {
        terminalHandle: 'term_coord',
        paneKey: COORDINATOR_PANE_KEY
      }
    }
    const result = await callBrief({ dispatch: dispatch.id }, coordCtx)
    expect(result.fetchedAt).toBeNull()
    expect(result.preamble).toContain(dispatch.id)
    expect(db.getDispatchContextById(dispatch.id)?.brief_fetched_at).toBeNull()
  })

  it('gives a clear error for an unknown dispatch id', async () => {
    const { runtime } = setupFixture()
    await expect(callBrief({ dispatch: 'ctx_does_not_exist' }, { runtime })).rejects.toThrow(
      'Dispatch ctx_does_not_exist was not found.'
    )
  })

  it('gives a clear error for a foreign worker, foreign session, foreign coordinator, or foreign peer', async () => {
    const { db, runtime, dispatch } = setupFixture()

    // Foreign worker terminal
    await expect(
      callBrief(
        { dispatch: dispatch.id },
        {
          runtime,
          orchestrationCompatibilityEvidence: {
            terminalHandle: 'term_foreign',
            paneKey: 'tab_f:leaf_f'
          }
        }
      )
    ).rejects.toThrow(`Dispatch ${dispatch.id} does not belong to this worker or Run.`)

    // Foreign chat session
    const foreignSessionId = parseOrcaSessionAddress(
      'orca_session_id:11111111-1111-4111-8111-111111111111'
    )
    if (!foreignSessionId) {
      throw new Error('Expected valid Orca session address')
    }
    await expect(
      callBrief(
        { dispatch: dispatch.id },
        {
          runtime,
          orchestrationCaller: {
            address: `orca_session_id:${foreignSessionId}`,
            terminalHandle: null,
            paneKey: null,
            orcaSessionId: foreignSessionId,
            sessionId: foreignSessionId,
            workspaceId: 'repo_1::wt'
          }
        }
      )
    ).rejects.toThrow(`Dispatch ${dispatch.id} does not belong to this caller or Run.`)

    // Foreign paired peer coordinating a different Run
    const peerRun = db.admitPeerRun({
      peerFingerprint: 'fp_other',
      peerRun: {
        conversationId: 'conv_other',
        runId: 'run_home_other',
        label: 'RemoteMac'
      }
    })
    await expect(
      callBrief(
        { dispatch: dispatch.id },
        {
          runtime,
          orchestrationCaller: peerCoordinatorCaller(peerRun)
        }
      )
    ).rejects.toThrow(`Dispatch ${dispatch.id} is not in the Run RemoteMac coordinates here.`)
  })

  it('rejects a supplied launchToken that fails attestation instead of falling back to claimed identity', async () => {
    const { db, runtime, dispatch } = setupFixture()
    vi.spyOn(runtime, 'verifyOrchestrationCompatibilityCaller').mockReturnValue(null)
    await expect(
      callBrief(
        { dispatch: dispatch.id },
        {
          runtime,
          orchestrationCompatibilityEvidence: {
            terminalHandle: 'term_worker',
            paneKey: 'tab_w:leaf_w',
            launchToken: 'bad_token'
          }
        }
      )
    ).rejects.toThrow(`Dispatch ${dispatch.id} rejected invalid launch-token attestation.`)
    expect(db.getDispatchContextById(dispatch.id)?.brief_fetched_at).toBeNull()
  })

  it('enforces stamp semantics across unattributed shell, session assignee, session coordinator, and same-Run peer callers', async () => {
    const { db, runtime, dispatch } = setupFixture()

    // Unattributed shell caller (stripped env) stamps brief_fetched_at.
    const unattributed = await callBrief({ dispatch: dispatch.id }, { runtime })
    expect(unattributed.fetchedAt).toEqual(expect.any(String))

    // Session callers (assignee stamps, coordinator does not) and same-Run peer (does not stamp).
    const coordSessionId = parseOrcaSessionAddress(
      'orca_session_id:22222222-2222-4222-8222-222222222222'
    )
    const workerSessionId = parseOrcaSessionAddress(
      'orca_session_id:33333333-3333-4333-8333-333333333333'
    )
    if (!coordSessionId || !workerSessionId) {
      throw new Error('Expected valid Orca session addresses')
    }
    const sessionRun = db.createRun({
      objective: 'Session brief access run',
      coordinatorHandle: `orca_session_id:${coordSessionId}`,
      coordinatorPaneKey: null,
      coordinatorOrcaSessionId: coordSessionId
    })
    const sessionTask = db.createTask({ runId: sessionRun.id, spec: 'Session access spec' })
    const sessionDispatch = db.createDispatchContext({
      taskId: sessionTask.id,
      assigneeHandle: `orca_session_id:${workerSessionId}`,
      creator: {
        kind: 'session',
        orcaSessionId: coordSessionId
      },
      maxDepth: 4
    })

    // Creator / Run coordinator session reads without stamping.
    const coordRead = await callBrief(
      { dispatch: sessionDispatch.id },
      {
        runtime,
        orchestrationCaller: {
          address: `orca_session_id:${coordSessionId}`,
          terminalHandle: null,
          paneKey: null,
          orcaSessionId: coordSessionId,
          sessionId: coordSessionId,
          workspaceId: 'repo_1::wt'
        }
      }
    )
    expect(coordRead.fetchedAt).toBeNull()

    // Same-Run peer coordinator reads without stamping.
    const samePeerRun = db.admitPeerRun({
      peerFingerprint: 'fp_same',
      peerRun: {
        conversationId: 'conv_same',
        runId: 'run_home_same',
        label: 'SameHome'
      }
    })
    const peerTask = db.createTask({ runId: samePeerRun.run_id, spec: 'Peer access spec' })
    const peerDispatch = db.createDispatchContext({
      taskId: peerTask.id,
      assigneeHandle: 'term_peer_worker',
      assigneePaneKey: 'tab_p:leaf_p',
      creator: { kind: 'system' },
      maxDepth: 4
    })
    const peerRead = await callBrief(
      { dispatch: peerDispatch.id },
      { runtime, orchestrationCaller: peerCoordinatorCaller(samePeerRun) }
    )
    expect(peerRead.fetchedAt).toBeNull()

    // Assignee session caller stamps brief_fetched_at.
    const assigneeRead = await callBrief(
      { dispatch: sessionDispatch.id },
      {
        runtime,
        orchestrationCaller: {
          address: `orca_session_id:${workerSessionId}`,
          terminalHandle: null,
          paneKey: null,
          orcaSessionId: workerSessionId,
          sessionId: workerSessionId,
          workspaceId: 'repo_1::wt'
        }
      }
    )
    expect(assigneeRead.fetchedAt).toEqual(expect.any(String))
  })

  it('preserves Antigravity sandbox guidance on existing Windows terminals when cached PTY agent fields are empty', async () => {
    const { db, runtime, run } = setupFixture()
    const existingTask = db.createTask({
      runId: run.id,
      spec: 'Existing Antigravity terminal task'
    })
    const existingDispatch = db.createDispatchContext({
      taskId: existingTask.id,
      assigneeHandle: 'term_existing_agy',
      assigneePaneKey: 'tab_a:leaf_a',
      creator: { kind: 'terminal', handle: 'term_coord', paneKey: COORDINATOR_PANE_KEY },
      maxDepth: 4
    })
    db.recordDispatchBriefContext(existingDispatch.id, { runsInAntigravity: true })
    vi.spyOn(runtime, 'getTerminalOrchestrationCliTarget').mockReturnValue({
      cliCommand: 'orca',
      runsOnNativeWindows: true
    })

    const result = await callBrief(
      { dispatch: existingDispatch.id },
      {
        runtime,
        orchestrationCompatibilityEvidence: {
          terminalHandle: 'term_existing_agy',
          paneKey: 'tab_a:leaf_a'
        }
      }
    )
    expect(result.preamble).toContain('BypassSandbox: true')
  })
})
