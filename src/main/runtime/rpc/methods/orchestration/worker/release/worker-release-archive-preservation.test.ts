import { writeFileSync, rmSync } from 'node:fs'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { OrchestrationError } from '../../../../../orchestration/orchestration-error'
import { releaseRemoteAttachment } from '../../../../../orchestration/legacy-remote/federated-worker-release-host'
import {
  createWorkerReleaseFixture,
  deferred,
  workerIncarnation,
  workerPaneKey,
  type WorkerReleaseFixture
} from './worker-release.test-fixture'
import { completeWorkerTerminalRelease } from './worker-release-completion'

let fixture: WorkerReleaseFixture | undefined
const tempFiles: string[] = []

function setup(): WorkerReleaseFixture {
  fixture = createWorkerReleaseFixture()
  return fixture
}

function writeClaudeTranscript(transcriptPath: string, text: string): void {
  tempFiles.push(transcriptPath)
  writeFileSync(
    transcriptPath,
    `${JSON.stringify({
      type: 'assistant',
      uuid: 'msg-1',
      timestamp: '2026-11-24T00:00:00.000Z',
      message: { role: 'assistant', content: [{ type: 'text', text }] }
    })}\n`
  )
}

function stubExactClaudeSession(
  f: WorkerReleaseFixture,
  sessionId: string,
  transcriptPath: string
): void {
  vi.spyOn(f.runtime, 'getExactWorkerProviderSession').mockReturnValue({
    paneKey: workerPaneKey,
    processIncarnation: workerIncarnation,
    connectionId: null,
    agent: 'claude',
    providerSession: { key: 'session_id', id: sessionId, transcriptPath },
    observedAt: 0
  })
}

afterEach(() => {
  while (tempFiles.length > 0) {
    rmSync(tempFiles.pop()!, { force: true })
  }
  fixture?.db.close()
  fixture = undefined
  vi.restoreAllMocks()
})

describe('worker release archive preservation (#19219)', () => {
  it('restores the captured archive when Keep open, Allow Auto-Close, and a fresh release join a closing auto-release', async () => {
    const f = setup()
    vi.spyOn(f.runtime, 'isWorkerAgentInTurn').mockReturnValue(false)
    const { dispatchId } = await f.startSettledWorker()
    const resource = f.db.getWorkerTerminalResourceByOwner(dispatchId)!
    const sessionId = `race-rejoin-${Date.now()}`
    const transcriptPath = f.saveSession(resource.id, sessionId)
    writeClaudeTranscript(transcriptPath, 'rejoined release output')
    stubExactClaudeSession(f, sessionId, transcriptPath)

    f.db.db
      .prepare(
        `UPDATE worker_terminal_resources
         SET auto_release_at = datetime('now', '-1 minute'),
             auto_release_dispatch_id = owner_dispatch_id
         WHERE owner_dispatch_id = ?`
      )
      .run(dispatchId)
    expect(f.db.claimDueWorkerTerminalAutoReleases(Date.now())).toBe(1)

    const closing = deferred<{ handle: string; tabId: string; ptyKilled: boolean }>()
    vi.mocked(f.runtime.closeTerminal).mockImplementationOnce(() => closing.promise)

    const held = completeWorkerTerminalRelease({
      runtime: f.runtime,
      db: f.db,
      dispatchId,
      resource: f.db.getWorkerTerminalResourceByOwner(dispatchId)!,
      mode: 'recovery'
    })
    await vi.waitFor(() => expect(f.runtime.closeTerminal).toHaveBeenCalledTimes(1))
    expect(f.db.getWorkerTerminalArchive(dispatchId)).toBeDefined()

    await f.call('orchestration.workerKeepOpen', { paneKey: workerPaneKey, keep: true })
    await f.call('orchestration.workerKeepOpen', { paneKey: workerPaneKey, keep: false })
    const joined = f.call('orchestration.workerRelease', { dispatch: dispatchId })
    await vi.waitFor(() =>
      expect(f.db.getWorkerTerminalResourceByOwner(dispatchId)?.release_state).toBe('requested')
    )
    expect(f.db.getWorkerTerminalArchive(dispatchId)).toBeUndefined()

    closing.resolve({ handle: 'term_worker', tabId: 'tab-worker', ptyKilled: true })

    await expect(held).resolves.toMatchObject({
      dispatchId,
      state: 'released',
      archive: { source: 'transcript', status: 'captured' }
    })
    await expect(joined).resolves.toMatchObject({
      dispatchId,
      state: 'already_released',
      archive: { source: 'transcript', status: 'captured' }
    })
    expect(f.db.getWorkerTerminalArchive(dispatchId)).toBeDefined()
    expect(
      JSON.stringify(await f.call('orchestration.workerRead', { dispatch: dispatchId }))
    ).toContain('rejoined release output')
  })

  it('leaves the worker retained with no resurrected archive when Keep open stays active during close', async () => {
    const f = setup()
    vi.spyOn(f.runtime, 'isWorkerAgentInTurn').mockReturnValue(false)
    const { dispatchId } = await f.startSettledWorker()
    const resource = f.db.getWorkerTerminalResourceByOwner(dispatchId)!
    const sessionId = `race-kept-${Date.now()}`
    const transcriptPath = f.saveSession(resource.id, sessionId)
    writeClaudeTranscript(transcriptPath, 'kept worker output')
    stubExactClaudeSession(f, sessionId, transcriptPath)

    f.db.db
      .prepare(
        `UPDATE worker_terminal_resources
         SET auto_release_at = datetime('now', '-1 minute'),
             auto_release_dispatch_id = owner_dispatch_id
         WHERE owner_dispatch_id = ?`
      )
      .run(dispatchId)
    expect(f.db.claimDueWorkerTerminalAutoReleases(Date.now())).toBe(1)

    const closing = deferred<{ handle: string; tabId: string; ptyKilled: boolean }>()
    vi.mocked(f.runtime.closeTerminal).mockImplementationOnce(() => closing.promise)

    const held = completeWorkerTerminalRelease({
      runtime: f.runtime,
      db: f.db,
      dispatchId,
      resource: f.db.getWorkerTerminalResourceByOwner(dispatchId)!,
      mode: 'recovery'
    })
    await vi.waitFor(() => expect(f.runtime.closeTerminal).toHaveBeenCalledTimes(1))
    await f.call('orchestration.workerKeepOpen', { paneKey: workerPaneKey, keep: true })
    expect(f.db.getWorkerTerminalArchive(dispatchId)).toBeUndefined()

    closing.resolve({ handle: 'term_worker', tabId: 'tab-worker', ptyKilled: true })

    await expect(held).resolves.toMatchObject({
      dispatchId,
      state: 'retained',
      reason: 'user_kept',
      archive: null
    })
    expect(f.db.getWorkerTerminalResourceByOwner(dispatchId)?.release_state).toBe('retained')
    expect(f.db.getWorkerTerminalArchive(dispatchId)).toBeUndefined()
  })

  it('derives an archive row when settleWorkerStop or settleDeadWorkerTerminalReleases settles a dead terminal without one', async () => {
    const f = setup()
    const { dispatchId: stoppedWithSession } = await f.startWorker()
    const stoppedRes = f.db.getWorkerTerminalResourceByOwner(stoppedWithSession)!
    const sessionId = `stopped-session-${Date.now()}`
    const transcriptPath = f.saveSession(stoppedRes.id, sessionId)
    writeClaudeTranscript(transcriptPath, 'stopped worker transcript')
    f.db.db
      .prepare("UPDATE worker_dispatches SET state = 'stopping' WHERE dispatch_id = ?")
      .run(stoppedWithSession)
    f.db.settleWorkerStop(stoppedWithSession)

    expect(f.db.getWorkerTerminalResourceByOwner(stoppedWithSession)).toMatchObject({
      release_state: 'released',
      archive_source: 'transcript',
      archive_status: 'captured'
    })
    expect(f.db.getWorkerTerminalArchive(stoppedWithSession)).toBeDefined()
    expect(
      JSON.stringify(await f.call('orchestration.workerRead', { dispatch: stoppedWithSession }))
    ).toContain('stopped worker transcript')

    // Swept dead terminal without resume_session still writes an explicit unavailable archive row.
    const f2 = createWorkerReleaseFixture()
    try {
      const { dispatchId: sweptNoSession } = await f2.startSettledWorker()
      const sweptRes = f2.db.getWorkerTerminalResourceByOwner(sweptNoSession)!
      const settledCount = f2.db.settleDeadWorkerTerminalReleases([
        {
          requestingDispatchId: sweptNoSession,
          resourceId: sweptRes.id,
          processIncarnation: sweptRes.process_incarnation!,
          hostScope: sweptRes.host_scope
        }
      ])
      expect(settledCount).toBe(1)
      expect(f2.db.getWorkerTerminalResourceByOwner(sweptNoSession)).toMatchObject({
        release_state: 'released',
        archive_source: 'terminal',
        archive_status: 'unavailable'
      })
      expect(f2.db.getWorkerTerminalArchive(sweptNoSession)).toMatchObject({
        kind: 'terminal_tail'
      })
    } finally {
      f2.db.close()
    }
  })

  it('reads saved transcript output for settled missing workers without mutating custody, while keeping active and identity_changed errors', async () => {
    const f = setup()
    const { dispatchId } = await f.startSettledWorker()
    const resource = f.db.getWorkerTerminalResourceByOwner(dispatchId)!
    const sessionId = `missing-retained-${Date.now()}`
    const transcriptPath = f.saveSession(resource.id, sessionId)
    writeClaudeTranscript(transcriptPath, 'post-worktree-rm transcript')

    // Check user_kept, legacy user_owned, and not_requested custody states after terminal loss.
    f.goneAfterSettle()
    for (const mode of ['user_kept', 'user_owned', 'not_requested'] as const) {
      if (mode === 'user_kept') {
        f.db.db
          .prepare(
            "UPDATE worker_terminal_resources SET ownership_state = 'owned', release_state = 'retained', retained_reason = 'user_kept' WHERE id = ?"
          )
          .run(resource.id)
      } else if (mode === 'user_owned') {
        f.db.db
          .prepare(
            "UPDATE worker_terminal_resources SET ownership_state = 'user_owned', release_state = 'retained', retained_reason = NULL WHERE id = ?"
          )
          .run(resource.id)
      } else {
        f.db.db
          .prepare(
            "UPDATE worker_terminal_resources SET ownership_state = 'owned', release_state = 'not_requested', retained_reason = NULL WHERE id = ?"
          )
          .run(resource.id)
      }
      const before = f.db.getWorkerTerminalResource(resource.id)!
      for (const source of [undefined, 'transcript'] as const) {
        const result = await f.call('orchestration.workerRead', {
          dispatch: dispatchId,
          ...(source ? { source } : {})
        })
        expect(result).toMatchObject({
          dispatchId,
          archived: true,
          status: { liveness: 'unverifiable' }
        })
        expect(JSON.stringify(result)).toContain('post-worktree-rm transcript')
      }
      expect(f.db.getWorkerTerminalResource(resource.id)?.release_state).toBe(before.release_state)
      expect(f.db.getWorkerTerminalResource(resource.id)?.ownership_state).toBe(
        before.ownership_state
      )
    }

    // Requesting terminal output on a missing settled worker with no terminal archive still fails.
    await expect(
      f.call('orchestration.workerRead', { dispatch: dispatchId, source: 'terminal' })
    ).rejects.toMatchObject({ code: 'worker_identity_changed' })

    // A stored transcript-only archive on a retained missing worker keeps source: 'terminal' failing with worker_identity_changed.
    f.db.storeWorkerTerminalArchiveBeforeStop({
      dispatchId,
      resourceId: resource.id,
      kind: 'transcript_pin',
      content: JSON.stringify({
        version: 3,
        agent: 'claude',
        sessionId,
        transcriptPath
      }),
      archiveSource: 'transcript',
      archiveStatus: 'captured'
    })
    await expect(
      f.call('orchestration.workerRead', { dispatch: dispatchId, source: 'terminal' })
    ).rejects.toMatchObject({ code: 'worker_identity_changed' })
    expect(
      JSON.stringify(
        await f.call('orchestration.workerRead', { dispatch: dispatchId, source: 'transcript' })
      )
    ).toContain('post-worktree-rm transcript')
    expect(
      JSON.stringify(await f.call('orchestration.workerRead', { dispatch: dispatchId }))
    ).toContain('post-worktree-rm transcript')
    f.db.db.prepare('DELETE FROM worker_terminal_archives WHERE dispatch_id = ?').run(dispatchId)

    // A settled worker whose terminal resolved to a different incarnation still fails.
    f.terminalBack()
    vi.mocked(f.runtime.getTerminalProcessIncarnation).mockReturnValue(
      'pty-other:99999999-9999-4999-8999-999999999999'
    )
    await expect(
      f.call('orchestration.workerRead', { dispatch: dispatchId, source: 'transcript' })
    ).rejects.toBeInstanceOf(OrchestrationError)
    await expect(
      f.call('orchestration.workerRead', { dispatch: dispatchId, source: 'transcript' })
    ).rejects.toMatchObject({ code: 'worker_identity_changed' })

    // Active (ready) worker whose terminal is missing still throws worker_identity_changed.
    const fActive = createWorkerReleaseFixture()
    try {
      const { dispatchId: activeDispatch } = await fActive.startWorker()
      const activeRes = fActive.db.getWorkerTerminalResourceByOwner(activeDispatch)!
      const activeSession = `active-missing-${Date.now()}`
      const activeTranscript = fActive.saveSession(activeRes.id, activeSession)
      writeClaudeTranscript(activeTranscript, 'active output')
      fActive.goneAfterSettle()
      await expect(
        fActive.call('orchestration.workerRead', { dispatch: activeDispatch, source: 'transcript' })
      ).rejects.toMatchObject({ code: 'worker_identity_changed' })
    } finally {
      fActive.db.close()
    }
  })

  async function startPendingRemoteClose(dispatchId: string) {
    const f = setup()
    const worktreeId = `repo::/wt/${dispatchId}`
    const remoteHandle = `term_${dispatchId}`
    const remoteIncarnation = 'pty-remote:22222222-2222-4222-8222-222222222222'
    f.db.createRemoteDispatchAttachment({
      runId: f.activeRunId,
      dispatchId,
      taskId: `t_${dispatchId}`,
      homePeerFingerprint: 'peer_home',
      protocolVersion: 1,
      runtimeEpoch: 'epoch_remote',
      mutationReceipt: {
        callerFingerprint: 'peer_home',
        requestId: `req_${dispatchId}`,
        method: 'orchestration.federationAttachStart',
        payloadHash: `h_${dispatchId}`
      }
    })
    f.db.prepareRemoteAttachmentAuthority({
      dispatchId,
      paneKey: workerPaneKey,
      processIncarnation: remoteIncarnation,
      worktreeId,
      terminalHandle: remoteHandle,
      setupState: 'completed',
      effects: [
        {
          kind: 'worktree',
          action: 'created_top_level',
          id: worktreeId,
          hostScope: JSON.stringify({ kind: 'local', hostId: 'local' })
        },
        { kind: 'terminal', role: 'agent', action: 'created', id: remoteHandle }
      ],
      hostScope: 'local',
      terminalOwnership: 'created'
    })
    f.db.recordRemoteAttachmentStage({
      dispatchId,
      stage: 'ready',
      state: 'succeeded'
    })
    vi.spyOn(f.runtime, 'getTerminalPaneKey').mockImplementation((handle) =>
      handle === remoteHandle ? workerPaneKey : null
    )
    vi.spyOn(f.runtime, 'getTerminalProcessIncarnation').mockImplementation((handle) =>
      handle === remoteHandle ? remoteIncarnation : null
    )
    const closing = deferred<{ handle: string; tabId: string; ptyKilled: boolean }>()
    vi.mocked(f.runtime.closeTerminal).mockImplementationOnce(() => closing.promise)

    const releasePromise = releaseRemoteAttachment({
      runtime: f.runtime,
      attachment: f.db.getRemoteDispatchAttachment(dispatchId)!,
      observation: {
        exact: true,
        status: 'live',
        terminal: {
          handle: remoteHandle,
          ptyId: 'pty-remote',
          worktreeId,
          worktreePath: `/wt/${dispatchId}`,
          branch: 'main',
          tabId: 'tab-remote',
          leafId: 'leaf-remote',
          title: 'worker',
          connected: true,
          writable: true,
          lastOutputAt: null,
          preview: '',
          paneRuntimeId: 1,
          rendererGraphEpoch: 1
        }
      }
    })
    await vi.waitFor(() => expect(f.runtime.closeTerminal).toHaveBeenCalledTimes(1))
    const resource = f.db.getWorkerTerminalResourceByOwner(dispatchId)!
    const keepOpen = () => {
      f.db.db
        .prepare(
          "UPDATE worker_terminal_resources SET release_state = 'retained', retained_reason = 'user_kept' WHERE id = ?"
        )
        .run(resource.id)
    }
    return { f, remoteHandle, closing, releasePromise, resource, keepOpen }
  }

  it('returns retained and does not mark a remote attachment released if Keep open wins during closeTerminal', async () => {
    const dispatchId = 'ctx_remote_keep_open_race'
    const ctx = await startPendingRemoteClose(dispatchId)
    ctx.keepOpen()
    ctx.closing.resolve({ handle: ctx.remoteHandle, tabId: 'tab-remote', ptyKilled: true })

    await expect(ctx.releasePromise).resolves.toMatchObject({
      dispatchId,
      state: 'retained',
      reason: 'user_kept',
      processAction: 'closed_agent_terminal'
    })
    expect(ctx.f.db.getRemoteDispatchAttachment(dispatchId)?.stage).not.toBe('released')
  })

  it.each([
    {
      name: 'transient_rejection',
      settle: (ctx: Awaited<ReturnType<typeof startPendingRemoteClose>>) =>
        ctx.closing.reject(new Error('endpoint unavailable')),
      expectedProcessAction: 'none'
    },
    {
      name: 'nontransient_rejection',
      settle: (ctx: Awaited<ReturnType<typeof startPendingRemoteClose>>) =>
        ctx.closing.reject(new Error('close failed permanently')),
      expectedProcessAction: 'none'
    },
    {
      name: 'noop_close',
      settle: (ctx: Awaited<ReturnType<typeof startPendingRemoteClose>>) =>
        ctx.closing.resolve({ handle: ctx.remoteHandle, tabId: 'tab-remote', ptyKilled: false }),
      expectedProcessAction: 'closed_agent_terminal'
    }
  ])(
    'returns current custody state on remote close failure ($name) when Keep open wins',
    async ({ name, settle, expectedProcessAction }) => {
      const dispatchId = `ctx_remote_kept_${name}`
      const ctx = await startPendingRemoteClose(dispatchId)
      ctx.keepOpen()
      settle(ctx)
      await expect(ctx.releasePromise).resolves.toMatchObject({
        dispatchId,
        state: 'retained',
        reason: 'user_kept',
        processAction: expectedProcessAction
      })
      expect(ctx.f.db.getWorkerTerminalResource(ctx.resource.id)?.release_state).toBe('retained')
    }
  )

  it.each([
    {
      name: 'transient_rejection',
      settle: (ctx: Awaited<ReturnType<typeof startPendingRemoteClose>>) =>
        ctx.closing.reject(new Error('endpoint unavailable')),
      expectedState: 'release_pending',
      expectedProcessAction: 'none',
      expectedDbState: 'releasing'
    },
    {
      name: 'nontransient_rejection',
      settle: (ctx: Awaited<ReturnType<typeof startPendingRemoteClose>>) =>
        ctx.closing.reject(new Error('close failed permanently')),
      expectedState: 'release_unknown',
      expectedProcessAction: 'none',
      expectedDbState: 'unknown'
    },
    {
      name: 'noop_close',
      settle: (ctx: Awaited<ReturnType<typeof startPendingRemoteClose>>) =>
        ctx.closing.resolve({ handle: ctx.remoteHandle, tabId: 'tab-remote', ptyKilled: false }),
      expectedState: 'release_unknown',
      expectedProcessAction: 'closed_agent_terminal',
      expectedDbState: 'unknown'
    }
  ])(
    'preserves failure receipt on remote close failure ($name) while still releasing',
    async ({ name, settle, expectedState, expectedProcessAction, expectedDbState }) => {
      const dispatchId = `ctx_remote_fail_${name}`
      const ctx = await startPendingRemoteClose(dispatchId)
      settle(ctx)
      await expect(ctx.releasePromise).resolves.toMatchObject({
        dispatchId,
        state: expectedState,
        processAction: expectedProcessAction
      })
      expect(ctx.f.db.getWorkerTerminalResource(ctx.resource.id)?.release_state).toBe(
        expectedDbState
      )
    }
  )
})
