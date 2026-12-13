import { afterEach, describe, expect, it, vi } from 'vitest'
import { createWorkerReleaseFixture, isStartReceipt } from '../release/worker-release.test-fixture'
import { partialRuntimeStore } from '../../../../../construction/test-context/runtime-store-partial-fixture'
import type { RuntimeStore } from '../../../../../construction/runtime-store-contract'
import { mergeWorktreeMetaForWrite } from '../../../../../../persistence/loading-store/worktree-metadata/worktree-meta-write-normalization'

const WINDOWS_WORKTREE =
  '1a1b17f1-66da-43d7-a0de-e25565a53a3a::F:/orca-workspaces/OrbisCXM/piso-15230'
const FOLDER_WORKSPACE = 'folder:notes'

function fixtureWith(workspace: { id: string; branch: string }, store?: RuntimeStore) {
  const fixture = createWorkerReleaseFixture(store)
  vi.mocked(fixture.runtime.showManagedTerminalWorkspace).mockResolvedValue(
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: worker start reads only the workspace id, repo and branch.
    { ...workspace, repoId: 'repo' } as never
  )
  vi.mocked(fixture.runtime.createTerminal).mockResolvedValue({
    handle: 'term_worker',
    worktreeId: workspace.id,
    title: 'worker'
  })
  vi.spyOn(fixture.runtime, 'getFolderWorkspacePath').mockImplementation((id) =>
    id === 'notes' ? 'C:\\Users\\me\\notes' : undefined
  )
  return fixture
}

async function startIn(
  fixture: ReturnType<typeof fixtureWith>,
  worktree: string,
  spec: string
): Promise<{ dispatchId: string }> {
  const task = fixture.db.createTask({ spec, runId: fixture.activeRunId })
  const receipt = await fixture.call('orchestration.workerStart', {
    task: task.id,
    from: 'term_coord',
    worktree: `id:${worktree}`,
    agent: 'codex'
  })
  if (!isStartReceipt(receipt)) {
    throw new Error(`expected a worker start receipt, got ${JSON.stringify(receipt)}`)
  }
  return receipt
}

describe('worker answers name the Task and where its worker runs', () => {
  let close: (() => void) | undefined
  afterEach(() => {
    close?.()
    vi.restoreAllMocks()
  })

  it('reads a Windows drive worktree path out of its id and the branch placement found', async () => {
    const fixture = fixtureWith({
      id: WINDOWS_WORKTREE,
      branch: 'refs/heads/Tauri-EPO/piso-15230'
    })
    close = () => fixture.db.close()
    const placed = {
      taskTitle: 'Selftests for piso 15230',
      worktreePath: 'F:/orca-workspaces/OrbisCXM/piso-15230'
    }

    const receipt = await startIn(
      fixture,
      WINDOWS_WORKTREE,
      '# Selftests for piso 15230\n\nRun them.'
    )
    expect(receipt).toMatchObject({ state: 'ready', ...placed, branch: 'Tauri-EPO/piso-15230' })
    await expect(
      fixture.call('orchestration.workerShow', { dispatch: receipt.dispatchId })
    ).resolves.toMatchObject({ ...placed, branch: 'Tauri-EPO/piso-15230' })
    await expect(
      fixture.call('orchestration.workerList', { run: fixture.activeRunId })
    ).resolves.toMatchObject({ workers: [{ dispatchId: receipt.dispatchId, ...placed }] })
  })

  it('names the branch a new top-level worktree was created on', async () => {
    const created = { id: 'repo::/work/piso-15230', branch: 'refs/heads/Tauri-EPO/piso-15230' }
    const fixture = fixtureWith(created)
    close = () => fixture.db.close()
    vi.spyOn(fixture.runtime, 'showRepo').mockResolvedValue(
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: creation reads only the repo's identity.
      { id: 'repo', path: '/work/repo' } as never
    )
    vi.spyOn(fixture.runtime, 'createManagedWorktree').mockImplementation(async (options) => {
      const terminal = { handle: 'term_worker', worktreeId: created.id, title: 'worker' }
      options.onStartupTerminalCreated?.(terminal)
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: worker creation reads only the worktree record and its startup terminal.
      return {
        worktree: { ...created, repoId: 'repo', displayName: 'piso-15230' },
        startupTerminal: terminal
      } as never
    })
    vi.spyOn(fixture.runtime, 'listTerminals').mockResolvedValue({
      terminals: [],
      totalCount: 0,
      truncated: false
    })
    const task = fixture.db.createTask({ spec: 'Selftests', runId: fixture.activeRunId })

    await expect(
      fixture.call('orchestration.workerStart', {
        task: task.id,
        from: 'term_coord',
        worktree: 'new-top-level',
        repo: 'repo',
        name: 'piso-15230',
        agent: 'codex'
      })
    ).resolves.toMatchObject({
      state: 'ready',
      worktreePath: '/work/piso-15230',
      branch: 'Tauri-EPO/piso-15230'
    })
  })

  it("takes a folder workspace's path from its record, with no branch", async () => {
    const fixture = fixtureWith({ id: FOLDER_WORKSPACE, branch: '' })
    close = () => fixture.db.close()

    const receipt = await startIn(fixture, FOLDER_WORKSPACE, 'Tidy the notes')
    const placed = { taskTitle: 'Tidy the notes', worktreePath: 'C:\\Users\\me\\notes' }
    expect(receipt).toMatchObject({ state: 'ready', ...placed, branch: null })
    await expect(
      fixture.call('orchestration.workerShow', { dispatch: receipt.dispatchId })
    ).resolves.toMatchObject({ ...placed, branch: null })
    await expect(
      fixture.call('orchestration.workerList', { run: fixture.activeRunId })
    ).resolves.toMatchObject({ workers: [placed] })
  })

  it("names a local TaskFolder's own directory even when its repo is also on an SSH host", async () => {
    const taskFolder = 'repo::/projects/root::workspace:4f6c2a1e-8d3b-4c5a-9e7f-1b2c3d4e5f60'
    const meta = mergeWorktreeMetaForWrite(
      undefined,
      { taskFolderRoot: '/workspaces/job' },
      { instanceId: 'job', hostId: 'local' }
    )
    const repo = {
      id: 'repo',
      path: '/projects/root',
      kind: 'folder' as const,
      displayName: 'root',
      badgeColor: '',
      addedAt: 1
    }
    const store = partialRuntimeStore({
      getRepos: () => [repo, { ...repo, connectionId: 'build-box' }],
      getWorktreeMeta: (id) => (id === taskFolder ? meta : undefined),
      peekWorktreeMetaForHost: (id, hostId) =>
        id === taskFolder && hostId === 'local' ? meta : undefined
    })
    const fixture = fixtureWith({ id: taskFolder, branch: '' }, store)
    close = () => fixture.db.close()

    const receipt = await startIn(fixture, taskFolder, 'Ship the job')
    const placed = { worktreePath: '/workspaces/job' }
    expect(receipt).toMatchObject({ state: 'ready', ...placed })
    await expect(
      fixture.call('orchestration.workerShow', { dispatch: receipt.dispatchId })
    ).resolves.toMatchObject(placed)
    await expect(
      fixture.call('orchestration.workerList', { run: fixture.activeRunId })
    ).resolves.toMatchObject({ workers: [placed] })
  })

  it('answers null for a worker that never got a workspace and a Task with no title', async () => {
    const fixture = fixtureWith({ id: WINDOWS_WORKTREE, branch: '' })
    close = () => fixture.db.close()
    const task = fixture.db.createTask({ spec: 'old work', runId: fixture.activeRunId })
    fixture.db.db.prepare('UPDATE tasks SET task_title = NULL WHERE id = ?').run(task.id)
    const { dispatch } = fixture.db.createStartingWorkerDispatch({
      creator: { kind: 'system' },
      maxDepth: 10,
      taskId: task.id,
      startOptions: {}
    })
    fixture.db.failWorkerStart(dispatch.id, 'terminal_create', 'no terminal')

    const unknown = { taskTitle: null, worktreePath: null }
    await expect(
      fixture.call('orchestration.workerShow', { dispatch: dispatch.id })
    ).resolves.toMatchObject({ ...unknown, branch: null })
    await expect(
      fixture.call('orchestration.workerList', { run: fixture.activeRunId })
    ).resolves.toMatchObject({ workers: [{ dispatchId: dispatch.id, ...unknown }] })
  })
})
