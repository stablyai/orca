import { execFileSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { installFakeAppEnvironment } from '../../../../../../../config/scripts/test-runtime/environment/vitest-host-ports-setup'
import { eraseRpcMethods, isStreamingMethod, type RpcContext } from '../../../core'
import { OrcaRuntimeService } from '../../../../orca-runtime'
import { OrchestrationDb } from '../../../../orchestration/db/orchestration-db'
import { peerCoordinatorCaller } from '../../../../orchestration/addressing/orchestration-caller-identity'
import { ORCHESTRATION_METHODS } from '../orchestration'
import { COORDINATOR_PANE_KEY } from '../rpc-test-harness'
import { DISPATCH_PREAMBLE_VALUES_MARKER } from '../../../../orchestration/workers/launch/worker-dispatch-preamble'
import { parseOrcaSessionAddress } from '#shared/agent-session/identity/orca-session-address'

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

  function setupFixture(handle = 'term_worker') {
    const db = new OrchestrationDb(':memory:')
    openDbs.push(db)
    const runtime = new OrcaRuntimeService(null)
    runtime.parts.crew.setOrchestrationDb(db)
    const run = db.runs.createRun({
      objective: 'Brief test run',
      coordinatorHandle: 'term_coord',
      coordinatorPaneKey: COORDINATOR_PANE_KEY
    })
    const started = db.workerStarts.createStartingWorkerDispatch({
      creator: { kind: 'terminal', handle: 'term_coord', paneKey: COORDINATOR_PANE_KEY },
      maxDepth: 4,
      taskSpec: 'Ship the Windows worker delivery fix with tests.',
      taskRunId: run.id,
      startOptions: {
        agent: 'codex',
        launch: { effective: { model: 'gpt-5.2-codex', effort: 'high' } }
      },
      runtimeEpoch: 'epoch_1'
    })
    const { task, dispatch } = started
    db.workerAuthority.prepareStartingWorkerAuthority({
      dispatchId: dispatch.id,
      handle,
      paneKey: 'tab_w:leaf_w',
      processIncarnation: 'inc_1',
      worktreeId: 'repo_1::C:\\Users\\alice\\repo',
      effects: [],
      setupState: 'not_applicable',
      terminalOwnership: 'created'
    })
    vi.spyOn(runtime.parts.orchestration, 'getTerminalOrchestrationCliTarget').mockReturnValue({
      cliCommand: 'orca',
      runsOnNativeWindows: true,
      runsInAntigravity: false
    })
    vi.spyOn(runtime.parts.records, 'getTerminalPaneKey').mockImplementation((handle) => {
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

  it('withholds the first brief when a stop wins against a resumed worker', async () => {
    const { db, runtime, dispatch } = setupFixture()
    db.dispatchBriefs.recordDispatchBriefContext(dispatch.id, { briefOnResume: true })
    db.workerDispatches.markWorkerStartUnknown(dispatch.id, 'turn_start_unobserved', 'No fetch yet')
    db.workerStops.beginWorkerStop(dispatch.id, 'epoch_1')

    await expect(callBrief({ dispatch: dispatch.id }, { runtime })).rejects.toMatchObject({
      code: 'dispatch_inactive'
    })
    expect(db.dispatches.getDispatchContextById(dispatch.id)?.brief_fetched_at).toBeNull()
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
    const peerRun = db.peerRuns.admitPeerRun({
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

  it('allows a token-carrying terminal worker without hook attestation to fetch its own brief on handle/pane match', async () => {
    const { db, runtime, dispatch } = setupFixture()
    // Non-hook agents (e.g. Pi, OpenCode) carry ORCA_AGENT_LAUNCH_TOKEN while verifier returns null.
    vi.spyOn(runtime.parts.orchestration, 'verifyOrchestrationCompatibilityCaller').mockReturnValue(
      null
    )
    const result = await callBrief(
      { dispatch: dispatch.id },
      {
        runtime,
        orchestrationCompatibilityEvidence: {
          terminalHandle: 'term_worker',
          paneKey: 'tab_w:leaf_w',
          launchToken: 'worker_launch_token'
        }
      }
    )
    expect(result.dispatchId).toBe(dispatch.id)
    expect(result.fetchedAt).toEqual(expect.any(String))
    expect(db.dispatches.getDispatchContextById(dispatch.id)?.brief_fetched_at).toBe(
      result.fetchedAt
    )
  })

  // Debian's /etc/profile sets PATH outright, and Codex runs each command in a login shell.
  it.skipIf(process.platform === 'win32')(
    "gives a Codex worker a report command that survives a login profile's own PATH",
    async () => {
      const root = mkdtempSync(join(tmpdir(), 'orca-login-path-'))
      try {
        const launcher = join(root, 'orca')
        writeFileSync(launcher, `#!/bin/sh\nprintf %s "$4 $5 $6" > '${root}/ran'\n`, {
          mode: 0o755
        })
        writeFileSync(join(root, '.bash_profile'), 'export PATH=/nonexistent\n')
        installFakeAppEnvironment({ getPath: () => root, getCliLauncherPath: () => launcher })
        const { runtime, dispatch } = setupFixture('structworker_1')
        vi.mocked(runtime.parts.orchestration.getTerminalOrchestrationCliTarget).mockRestore()

        const { preamble } = await callBrief({ dispatch: dispatch.id }, { runtime })
        const values = preamble.slice(preamble.lastIndexOf(DISPATCH_PREAMBLE_VALUES_MARKER))
        const report = /^ +(\S+ orchestration send .*--type worker_done .*)$/m.exec(values)?.[1]
        execFileSync('bash', ['-lc', report ?? ''], {
          env: { HOME: root, PATH: `${root}:/usr/bin:/bin` }
        })

        expect(readFileSync(join(root, 'ran'), 'utf8')).toBe('structworker_1 --type worker_done')
      } finally {
        rmSync(root, { recursive: true, force: true })
      }
    }
  )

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
    const sessionRun = db.runs.createRun({
      objective: 'Session brief access run',
      coordinatorHandle: `orca_session_id:${coordSessionId}`,
      coordinatorPaneKey: null,
      coordinatorOrcaSessionId: coordSessionId
    })
    const sessionTask = db.tasks.createTask({ runId: sessionRun.id, spec: 'Session access spec' })
    const sessionDispatch = db.dispatches.createDispatchContext({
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
    const samePeerRun = db.peerRuns.admitPeerRun({
      peerFingerprint: 'fp_same',
      peerRun: {
        conversationId: 'conv_same',
        runId: 'run_home_same',
        label: 'SameHome'
      }
    })
    const peerTask = db.tasks.createTask({ runId: samePeerRun.run_id, spec: 'Peer access spec' })
    const peerDispatch = db.dispatches.createDispatchContext({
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
})
