import { execFileSync } from 'node:child_process'
import { existsSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { verifyReadOnlyReport } from '../../../../../orchestration/workers/readonly/worker-readonly-check'
import {
  createWorkerReleaseFixture,
  isStartReceipt,
  type WorkerReleaseFixture
} from '../release/worker-release.test-fixture'

const WORKTREE = 'repo::worktree'
const COORDINATOR_WORKTREE = 'repo::coordinator'

function git(cwd: string, ...args: string[]): void {
  execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', ...args], { cwd })
}

describe('worker-start --readonly', () => {
  let fixture: WorkerReleaseFixture
  let root: string
  let resolveTarget: ReturnType<typeof vi.fn<() => Promise<unknown>>>

  beforeEach(() => {
    root = realpathSync(mkdtempSync(path.join(tmpdir(), 'orca-readonly-flow-')))
    git(root, 'init', '-q', '-b', 'main')
    writeFileSync(path.join(root, 'file'), 'one\n')
    git(root, 'add', '.')
    git(root, 'commit', '-q', '-m', 'init')
    fixture = createWorkerReleaseFixture()
    const { runtime } = fixture
    vi.mocked(runtime.showTerminal).mockImplementation(
      async (handle) =>
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: worker start reads only these fields.
        ({
          handle,
          worktreeId: handle === 'term_coord' ? COORDINATOR_WORKTREE : WORKTREE,
          status: 'running'
        }) as never
    )
    vi.mocked(runtime.showManagedTerminalWorkspace).mockImplementation(
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: worker start reads only the workspace id and repo.
      async (selector) => ({ id: selector.replace(/^id:/, ''), repoId: 'repo' }) as never
    )
    resolveTarget = vi.fn(async () => ({ worktree: { path: root }, executionHostId: 'local' }))
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the check reads only the path and host.
    vi.spyOn(runtime, 'resolveRuntimeFileTarget').mockImplementation(resolveTarget as never)
  })

  afterEach(() => {
    fixture.db.close()
    vi.restoreAllMocks()
    rmSync(root, { recursive: true, force: true })
  })

  async function start(params: Record<string, unknown> = {}) {
    const task = fixture.db.createTask({ spec: 'Review it', runId: fixture.activeRunId })
    const receipt = await fixture.call('orchestration.workerStart', {
      task: task.id,
      from: 'term_coord',
      agent: 'codex',
      worktree: `id:${WORKTREE}`,
      readonly: true,
      ...params
    })
    if (!isStartReceipt(receipt)) {
      throw new Error('worker start returned no receipt')
    }
    return { taskId: task.id, dispatchId: receipt.dispatchId, receipt }
  }

  async function report(worker: { taskId: string; dispatchId: string }, extra = {}) {
    const sent = await fixture.call('orchestration.send', {
      from: 'term_worker',
      type: 'worker_done',
      subject: 'Done',
      body: 'Reviewed.',
      payload: JSON.stringify({
        taskId: worker.taskId,
        dispatchId: worker.dispatchId,
        outcome: 'succeeded',
        ...extra
      })
    })
    const row = fixture.db.db
      .prepare('SELECT payload FROM messages ORDER BY sequence DESC LIMIT 1')
      .get()
    const payload = JSON.parse(String(row?.payload))
    return { sent, status: fixture.db.getTask(worker.taskId)?.status, payload }
  }

  const gitSnapshot = (status: string) => ({ readonly: { gitSnapshot: status } })

  it('lists what the worker changed in an accepted report and reverts nothing', async () => {
    const worker = await start()
    expect(worker.receipt).toMatchObject({ state: 'ready', ...gitSnapshot('enabled') })
    expect(vi.mocked(fixture.runtime.sendTerminalAgentPrompt).mock.calls[0]?.[1]).toContain(
      '=== READ-ONLY TASK ==='
    )
    writeFileSync(path.join(root, 'stray'), 'x')

    const { status, payload } = await report(worker, { readonlyVerification: { status: 'clean' } })
    expect(status).toBe('completed')
    expect(payload.readonlyVerification).toMatchObject({
      status: 'violation',
      readonlyViolation: { headChanged: false, added: ['stray'], modified: [], deleted: [] }
    })
    expect(existsSync(path.join(root, 'stray'))).toBe(true)
  })

  it('drops a check the worker wrote itself when it was not started read-only', async () => {
    const worker = await start({ readonly: undefined })
    expect(worker.receipt).not.toHaveProperty('readonly')
    const { status, payload } = await report(worker, { readonlyVerification: { status: 'clean' } })
    expect(status).toBe('completed')
    expect(payload).not.toHaveProperty('readonlyVerification')
  })

  it.each([
    ['folder', { path: () => tmpdir(), host: 'local' }, 'non_git'],
    ['SSH worktree', { path: () => root, host: 'ssh:box' }, 'remote_host_unverified'],
    ['unresolved workspace', null, 'unavailable']
  ])('says why a %s cannot be checked', async (_name, target, status) => {
    resolveTarget.mockImplementation(async () => {
      if (!target) {
        throw new Error('selector_not_found')
      }
      return { worktree: { path: target.path() }, executionHostId: target.host }
    })
    const worker = await start()
    expect(worker.receipt).toMatchObject(gitSnapshot(status))
    expect((await report(worker)).payload.readonlyVerification).toMatchObject({ status })
  })

  it('checks nothing in the worktree its coordinator works in', async () => {
    const worker = await start({ worktree: 'current' })
    expect(worker.receipt).toMatchObject(gitSnapshot('shared_worktree_unverified'))
    writeFileSync(path.join(root, 'stray'), 'x')
    expect((await report(worker)).payload.readonlyVerification).toMatchObject({
      status: 'shared_worktree_unverified'
    })
  })

  it('blames no one when another worker was in the worktree for part of the run', async () => {
    const sibling = (completedAt: string) => {
      const { dispatch } = fixture.db.createStartingWorkerDispatch({
        taskSpec: 'Edit it',
        taskRunId: fixture.activeRunId,
        creator: { kind: 'terminal', handle: 'term_coord' },
        maxDepth: 3,
        startOptions: { resolvedWorktreeId: WORKTREE }
      })
      const update = (sql: string, ...values: string[]) =>
        fixture.db.db.prepare(sql).run(...values, dispatch.id)
      update(`UPDATE worker_dispatches SET state = 'abandoned' WHERE dispatch_id = ?`)
      update(`UPDATE dispatch_contexts SET completed_at = ? WHERE id = ?`, completedAt)
    }
    sibling('2001-01-01 00:00:00')
    // One that lands after the baseline, while the brief is typed in.
    vi.mocked(fixture.runtime.sendTerminalAgentPrompt).mockImplementationOnce(async (handle) => {
      sibling('2999-01-01T00:00:00.000Z')
      return { handle, accepted: true, bytesWritten: 1 }
    })
    const worker = await start()
    expect(worker.receipt).toMatchObject(gitSnapshot('shared_worktree_unverified'))
    expect((await report(worker)).payload.readonlyVerification).toMatchObject({
      status: 'shared_worktree_unverified'
    })
  })

  it('keeps the check on a retry, and refuses it on a paired server before any effect', async () => {
    const first = await start()
    fixture.db.settleWorkerReport({ ...first, outcome: 'failed', result: 'usage limit' })
    await fixture.call('orchestration.workerRelease', { dispatch: first.dispatchId })
    const retry = { task: first.taskId, retryOf: first.dispatchId, readonly: undefined }
    const workers = () => fixture.db.db.prepare('SELECT count(*) AS n FROM worker_dispatches').get()
    const before = workers()
    for (const params of [{ ...retry, on: 'server' }, { on: 'server' }]) {
      await expect(start(params)).rejects.toMatchObject({
        code: 'capability_unsupported',
        message: expect.stringContaining('only for workers on this computer')
      })
    }
    expect(workers()).toEqual(before)
    expect((await start({ ...retry, worktree: undefined })).receipt).toMatchObject(
      gitSnapshot('enabled')
    )
  })

  describe('in a new worktree', () => {
    /** Creates the worktree as the runtime does: its agent is up before the create returns. */
    function createWorktree(
      setup: { state: string; startupPolicy: string },
      onAgentUp: () => Promise<void>
    ) {
      const { runtime } = fixture
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: worker start reads only these repo fields.
      vi.spyOn(runtime, 'showRepo').mockResolvedValue({ id: 'repo', path: root } as never)
      vi.spyOn(runtime, 'listTerminals').mockResolvedValue({
        terminals: [],
        totalCount: 0,
        truncated: false
      })
      vi.spyOn(runtime, 'createManagedWorktree').mockImplementation(async () => {
        await onAgentUp()
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: worker start reads only these fields.
        return {
          worktree: { id: WORKTREE, repoId: 'repo', displayName: 'new' },
          startupTerminal: { handle: 'term_worker' },
          setupReceipt: { hookFound: true, ...setup }
        } as never
      })
    }

    it.each([
      ['skipped Setup', { state: 'skipped', startupPolicy: 'start-immediately' }],
      ['Setup done before the agent', { state: 'succeeded', startupPolicy: 'wait-for-setup' }]
    ])('releases a brief fetched mid-launch only after the baseline (%s)', async (_name, setup) => {
      let edited: Promise<void> | undefined
      createWorktree(setup, async () => {
        const dispatchId = String(
          fixture.db.db.prepare('SELECT dispatch_id FROM worker_dispatches').get()?.dispatch_id
        )
        edited = Promise.resolve(
          fixture.call('orchestration.brief', { dispatch: dispatchId })
        ).then((brief) => {
          expect(brief).toMatchObject({ preamble: expect.stringContaining('READ-ONLY TASK') })
          writeFileSync(path.join(root, 'stray'), 'x')
        })
        await new Promise((resolve) => setImmediate(resolve))
        expect(existsSync(path.join(root, 'stray'))).toBe(false)
      })
      const worker = await start({ worktree: 'new-top-level', repo: 'id:repo' })
      await edited
      expect((await report(worker)).payload.readonlyVerification).toMatchObject({
        status: 'violation',
        readonlyViolation: { added: ['stray'] }
      })
    })

    it('does not check a worktree whose Setup runs beside the worker', async () => {
      createWorktree({ state: 'running', startupPolicy: 'start-immediately' }, async () => {})
      const worker = await start({ worktree: 'new-top-level', repo: 'id:repo' })
      expect(worker.receipt).toMatchObject(gitSnapshot('unavailable'))
    })
  })

  it('routes a report by the Dispatch as it stands once the worktree has been read', async () => {
    const worker = await start()
    resolveTarget.mockImplementationOnce(async () => {
      fixture.db.settleWorkerReport({ ...worker, outcome: 'failed', result: 'stopped' })
      return { worktree: { path: root }, executionHostId: 'local' }
    })
    const { sent, status } = await report(worker)
    // A finished worker's report is plain mail to its coordinator.
    expect(sent).toMatchObject({
      message: { type: 'status' },
      lifecycle: { action: 'settled', outcome: 'failed' }
    })
    expect(status).toBe('failed')
  })

  it('hands every other message back in the same turn', () => {
    const params = { type: 'status', payload: JSON.stringify({ readonlyVerification: 1 }) }
    expect(verifyReadOnlyReport(fixture.runtime, fixture.db, params)).toBe(params)
  })
})
