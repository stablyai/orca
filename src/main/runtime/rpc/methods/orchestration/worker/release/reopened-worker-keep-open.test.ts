import { afterEach, expect, it, vi } from 'vitest'
import {
  createWorkerReleaseFixture,
  isStartReceipt,
  workerPaneKey
} from './worker-release.test-fixture'

const reopenedPaneKey = 'tab_reopened:cccccccc-cccc-4ccc-8ccc-cccccccccccc'

afterEach(() => {
  vi.restoreAllMocks()
})

/** A follow-up to a worker whose terminal is gone reopens its conversation in a new one (#54908). */
it.each([
  ['the coordinator', 'retained', 'user_requested'],
  ['the user', 'retained', 'user_kept'],
  ['nobody', 'not_requested', null]
] as const)(
  'a reopened worker keeps the keep-open of the worker it follows (kept by %s)',
  async (keptBy, releaseState, retainedReason) => {
    const fixture = createWorkerReleaseFixture()
    const { db, runtime, call } = fixture
    try {
      const { dispatchId } = await fixture.startSettledWorker()
      if (keptBy === 'the coordinator') {
        await call('orchestration.workerRetain', { dispatch: dispatchId })
      } else if (keptBy === 'the user') {
        db.keepWorkerTerminalOpen(workerPaneKey)
      }
      fixture.saveSession(db.getWorkerTerminalResourceByOwner(dispatchId)!.id, 'claude-session')
      fixture.goneAfterSettle()
      vi.mocked(runtime.showTerminal).mockImplementation(async (handle) => {
        if (handle === 'term_worker') {
          throw new Error('terminal_handle_stale')
        }
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: follow-up reads only the handle, worktree and status of a shown terminal.
        return { handle, worktreeId: 'repo::worktree', status: 'running' } as never
      })
      vi.spyOn(runtime, 'inspectTerminalProcessIncarnationLiveness').mockResolvedValue('exited')
      vi.spyOn(runtime, 'resumeAgentSessionInWorkspace').mockResolvedValue({
        ok: true,
        handle: 'term_reopened',
        paneKey: reopenedPaneKey,
        ptyId: 'pty-reopened'
      })
      vi.mocked(runtime.getOrchestrationDispatchAuthority).mockImplementation((handle) =>
        handle === 'term_reopened'
          ? // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the stub supplies only the authority fields worker start reads.
            ({
              terminalHandle: handle,
              paneKey: reopenedPaneKey,
              processIncarnation: 'pty-worker:22222222-2222-4222-8222-222222222222',
              hostScope: { kind: 'local', hostId: 'local' }
            } as never)
          : null
      )

      const receipt: unknown = await call('orchestration.send', {
        from: 'term_coord',
        to: `dispatch:${dispatchId}`,
        subject: 'Next work',
        body: 'Continue'
      })

      expect(receipt).toMatchObject({ delivery: 'reopened', followUpOf: dispatchId })
      const reopened = isStartReceipt(receipt) ? receipt.dispatchId : ''
      expect(db.getWorkerTerminalResourceByOwner(reopened)).toMatchObject({
        terminal_handle: 'term_reopened',
        release_state: releaseState,
        retained_reason: retainedReason
      })
    } finally {
      db.close()
    }
  }
)

it('a kept-open worker that cannot resume keeps its keep-open when it starts fresh', async () => {
  const fixture = createWorkerReleaseFixture()
  const { db, runtime, call } = fixture
  const freshPaneKey = 'tab_fresh:dddddddd-dddd-4ddd-8ddd-dddddddddddd'
  try {
    const { dispatchId } = await fixture.startSettledWorker()
    await call('orchestration.workerRetain', { dispatch: dispatchId })
    // No saved conversation: the follow-up starts a fresh agent of the same kind.
    fixture.goneAfterSettle()
    vi.mocked(runtime.showTerminal).mockImplementation(async (handle) => {
      if (handle === 'term_worker') {
        throw new Error('terminal_handle_stale')
      }
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: follow-up reads only the handle, worktree and status of a shown terminal.
      return { handle, worktreeId: 'repo::worktree', status: 'running' } as never
    })
    vi.spyOn(runtime, 'inspectTerminalProcessIncarnationLiveness').mockResolvedValue('exited')
    vi.mocked(runtime.createTerminal).mockResolvedValue({
      handle: 'term_fresh',
      worktreeId: 'repo::worktree',
      title: 'worker'
    })
    vi.mocked(runtime.waitForTerminal).mockResolvedValue({
      handle: 'term_fresh',
      condition: 'tui-idle',
      satisfied: true,
      status: 'running',
      exitCode: null
    })
    vi.mocked(runtime.getOrchestrationDispatchAuthority).mockImplementation((handle) =>
      handle === 'term_fresh'
        ? // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the stub supplies only the authority fields worker start reads.
          ({
            terminalHandle: handle,
            paneKey: freshPaneKey,
            processIncarnation: 'pty-worker:33333333-3333-4333-8333-333333333333',
            hostScope: { kind: 'local', hostId: 'local' }
          } as never)
        : null
    )

    const receipt: unknown = await call('orchestration.send', {
      from: 'term_coord',
      to: `dispatch:${dispatchId}`,
      subject: 'Next work',
      body: 'Continue'
    })

    expect(receipt).toMatchObject({ delivery: 'started_fresh', followUpOf: dispatchId })
    const fresh = isStartReceipt(receipt) ? receipt.dispatchId : ''
    expect(db.getWorkerTerminalResourceByOwner(fresh)).toMatchObject({
      terminal_handle: 'term_fresh',
      release_state: 'retained',
      retained_reason: 'user_requested'
    })
  } finally {
    db.close()
  }
})
