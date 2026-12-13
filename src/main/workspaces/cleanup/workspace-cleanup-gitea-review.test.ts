import { execFileSync } from 'node:child_process'
import { existsSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import type { RawGiteaPullRequest } from '../../gitea/pull-request-mappers'
import { Store } from '../../persistence/loading-store/store'
import { closeTestStores, createSqliteTestStore } from '../../persistence/persistence-test-harness'
import { OrcaRuntimeService } from '../../runtime/orca-runtime'
import { LocalPtyProvider } from '../../providers/local-pty/local-pty-provider'
import { OrchestrationDb } from '../../runtime/orchestration/db/orchestration-db'
import { installRealWorkerThreadChildProcesses } from '../../worker-thread-child-process/worker-thread-child-process-real.test-fixtures'
import { hostWorktreeTarget } from '../../../shared/worktree/host-qualified-identity'
import { composeWorktreeId } from '../../../shared/worktree/id'
import { HEADLESS_RUNTIME_WINDOW_ID } from '../../../shared/remote-runtime/session-graph/runtime-session-contracts'
import { getDefaultWorkspaceCleanupRules } from '../../../shared/workspace-cleanup/workspace-cleanup-policy'
import { evaluateWorkspaceCleanup } from '../../../shared/workspace-cleanup/workspace-cleanup-evaluation'
import { WORKSPACE_CLEANUP_SCAN_METHOD } from '../../runtime/rpc/methods/workspaces/workspace-cleanup-scan-method'
import { WorkspaceCleanupGitEvidenceReuse } from '../../ipc/workspace-cleanup/workspace-cleanup-git-evidence-reuse'
import { collectWorkspaceCleanupWorkspaces } from './workspace-cleanup-run-evidence'
import { removeWorkspacesForCleanup } from './workspace-cleanup-removal-step'
import {
  closeWorktreeRemovalRecords,
  setWorktreeRemovalRecordsDirectory
} from '../removal/worktree-removal-table'

const { requestGitea } = vi.hoisted(() => ({
  requestGitea: vi.fn<(baseUrl: string, path: string) => Promise<unknown>>()
}))
vi.mock('../../gitea/api-request', () => ({ requestJsonAtBase: requestGitea }))

installRealWorkerThreadChildProcesses()

const roots: string[] = []
const dbs: OrchestrationDb[] = []

afterEach(async () => {
  await closeWorktreeRemovalRecords()
  setWorktreeRemovalRecordsDirectory(null)
  vi.restoreAllMocks()
  requestGitea.mockReset()
  dbs.splice(0).forEach((db) => db.close())
  await closeTestStores()
  roots.splice(0).forEach((root) => rmSync(root, { recursive: true, force: true }))
})

function git(cwd: string, args: string[]): string {
  return execFileSync(
    'git',
    ['-c', 'user.name=Test', '-c', 'user.email=test@example.com', ...args],
    {
      cwd,
      encoding: 'utf8'
    }
  ).trim()
}

async function setup(bot: boolean) {
  const now = Date.now() + 2 * 60 * 60 * 1000
  vi.spyOn(Date, 'now').mockReturnValue(now)
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'orca-gitea-cleanup-')))
  roots.push(root)
  const repoPath = join(root, 'repo')
  execFileSync('git', ['init', '-b', 'main', repoPath])
  git(repoPath, ['config', 'maintenance.auto', 'false'])
  git(repoPath, ['config', 'gc.auto', '0'])
  git(repoPath, ['remote', 'add', 'origin', 'https://codeberg.org/cleanup/example.git'])
  writeFileSync(join(repoPath, 'file.txt'), 'base\n')
  git(repoPath, ['add', '.'])
  git(repoPath, ['commit', '-m', 'init'])
  const checkout = join(root, 'feature')
  git(repoPath, ['worktree', 'add', '-b', 'feature', checkout, 'main'])
  // Git owns the spelling of worktree IDs, including drive separators on Windows.
  const worktreePath = git(checkout, ['rev-parse', '--show-toplevel'])
  writeFileSync(join(worktreePath, 'file.txt'), 'feature\n')
  git(worktreePath, ['add', '.'])
  git(worktreePath, ['commit', '-m', 'feature'])
  const head = git(worktreePath, ['rev-parse', 'HEAD'])
  writeFileSync(join(repoPath, 'file.txt'), 'squash edited while merging\n')
  git(repoPath, ['add', '.'])
  git(repoPath, ['commit', '-m', 'squash merge'])
  const store = createSqliteTestStore(Store, { dataFile: join(root, 'profile', 'data.json') })
  setWorktreeRemovalRecordsDirectory(join(root, 'profile'))
  const repo = { id: 'forge', path: repoPath, displayName: 'Forgejo', badgeColor: '', addedAt: 0 }
  store.addRepo(repo)
  const worktreeId = composeWorktreeId(repo.id, worktreePath)
  const target = hostWorktreeTarget({ id: worktreeId, hostId: 'local' })
  store.setWorktreeMeta(target, {
    linkedGiteaPR: 99,
    createdAt: now - 4 * 60 * 60 * 1000,
    lastActivityAt: now - 3 * 60 * 60 * 1000
  })
  const provider = new LocalPtyProvider()
  const runtime = new OrcaRuntimeService(store, undefined, { getLocalProvider: () => provider })
  runtime.setPtyController({
    write: (id, data) => provider.write(id, data),
    kill: () => {
      throw new Error('the fixture has no terminal to stop')
    },
    getForegroundProcess: (id) => provider.getForegroundProcess(id),
    listProcesses: (_hostId, options) => provider.listProcesses(options),
    listProcessesWithHostScope: async () => ({
      processes: await provider.listProcesses(),
      hostIds: ['local']
    })
  })
  await runtime.syncWindowGraph(HEADLESS_RUNTIME_WINDOW_ID, { tabs: [], leaves: [] })
  const db = new OrchestrationDb(':memory:')
  dbs.push(db)
  runtime.setOrchestrationDb(db)
  if (bot) {
    db.db.exec(`INSERT INTO runs(id,objective) VALUES('r','finish task');
      INSERT INTO dispatch_contexts(id,run_id,task_id,assignee_handle,status,origin_ref)
      VALUES('d','r','t','worker:d','completed','bot-item:i');`)
    db.db
      .prepare(`INSERT INTO worker_dispatches(dispatch_id,state,worktree_id,agent_terminal_handle,effects)
      VALUES('d','succeeded',?,'worker:d',?)`)
      .run(
        worktreeId,
        JSON.stringify([{ kind: 'worktree', id: worktreeId, action: 'created_child' }])
      )
    db.db
      .prepare(`INSERT INTO worker_terminal_resources(id,origin_dispatch_id,owner_dispatch_id,worktree_id,
      terminal_handle,ownership_state,release_state,created_at)
      VALUES('res','d','d',?,'worker:d','released','released',?)`)
      .run(
        worktreeId,
        new Date(now - 3 * 60 * 60 * 1000).toISOString().replace('T', ' ').slice(0, 19)
      )
  }
  let pr: RawGiteaPullRequest = {
    number: 99,
    title: 'Feature',
    state: 'closed',
    merged: true,
    html_url: 'https://codeberg.org/cleanup/example/pulls/99',
    head: { sha: head, ref: 'feature' },
    updated_at: new Date(now).toISOString()
  }
  let unavailable = false
  requestGitea.mockImplementation(async (baseUrl, path) => {
    if (unavailable || baseUrl !== 'https://codeberg.org/api/v1') {
      throw new Error('provider unavailable')
    }
    if (path === '/repos/cleanup/example/pulls/99') {
      return pr
    }
    if (path === `/repos/cleanup/example/commits/${head}/status`) {
      return { statuses: [] }
    }
    throw new Error(`Unexpected provider resource: ${path}`)
  })
  const rules = { ...getDefaultWorkspaceCleanupRules(), merged: { enabled: true } }
  const collect = async (reuse?: WorkspaceCleanupGitEvidenceReuse, readBudget?: number) => {
    const pass = reuse?.beginPass({ reuse: true, now, readBudget })
    const workspaces = await collectWorkspaceCleanupWorkspaces({
      store,
      runtime,
      globalRules: rules,
      now,
      worktreeId,
      gitEvidenceReuse: pass,
      readPairedFolderChildren: async () => ({ complete: true, children: [] })
    })
    const workspace = workspaces.find((entry) => entry.ref.worktreeId === worktreeId)
    if (!workspace) {
      throw new Error('cleanup did not list the real worktree')
    }
    pass?.commit([worktreeId])
    return workspace
  }
  const remove = async (workspace: Awaited<ReturnType<typeof collect>>) => {
    const decision = evaluateWorkspaceCleanup(workspace.input, workspace.policy, now)
    if (decision.action !== 'delete') {
      throw new Error(`workspace not eligible: ${JSON.stringify(decision)}`)
    }
    const [result] = await removeWorkspacesForCleanup({
      runtime,
      store,
      globalRules: () => rules,
      now: () => now,
      removals: [{ workspace, ref: workspace.ref, reason: decision.reason }]
    })
    return result!.outcome
  }
  return {
    runtime,
    store,
    target,
    worktreeId,
    worktreePath,
    repoPath,
    head,
    now,
    collect,
    remove,
    setPR: (next: Partial<RawGiteaPullRequest>) => {
      pr = { ...pr, ...next }
    },
    failProvider: () => {
      unavailable = true
    }
  }
}

it('offers a Forgejo squash merge through the host scan and runner only while it contains live HEAD', async () => {
  const s = await setup(false)
  const scan = await WORKSPACE_CLEANUP_SCAN_METHOD.handler(
    { worktreeIds: [s.worktreeId] },
    { runtime: s.runtime }
  )
  expect(
    scan.candidates.find((row) => row.worktreeId === s.worktreeId)?.git.merge?.mergedReview
  ).toEqual({ provider: 'gitea', number: 99, containsHead: true, headOid: s.head })
  const workspace = await s.collect()
  expect(evaluateWorkspaceCleanup(workspace.input, workspace.policy, s.now)).toEqual({
    action: 'delete',
    reason: 'merged'
  })
  s.store.setWorktreeMeta(s.target, {
    linkedItems: [
      {
        type: 'pr',
        provider: 'gitea',
        number: 99,
        url: 'https://other.example/cleanup/example/pulls/99'
      }
    ]
  })
  const relinked = await s.collect()
  expect(relinked.input.blockers).toContain('open-pr')
  expect(relinked.input.git.merge?.mergedReview).toBeUndefined()
  s.store.setWorktreeMeta(s.target, {
    linkedItems: [
      {
        type: 'pr',
        provider: 'gitea',
        number: 99,
        url: 'https://codeberg.org/cleanup/example/pulls/99'
      }
    ]
  })
  expect((await s.collect()).input.git.merge?.mergedReview?.containsHead).toBe(true)
  writeFileSync(join(s.worktreePath, 'late.txt'), 'new local work\n')
  const dirty = await s.collect()
  expect(dirty.input.blockers).toContain('dirty-files')
  git(s.worktreePath, ['add', 'late.txt'])
  git(s.worktreePath, ['commit', '-m', 'after merge'])
  const changed = await s.collect()
  expect(changed.input.git.merge?.mergedReview?.containsHead).toBe(false)
  expect(evaluateWorkspaceCleanup(changed.input, changed.policy, s.now).action).toBe('keep')
  expect(existsSync(s.worktreePath)).toBe(true)
})

it('rechecks a settled bot review before deletion and preserves its unmerged branch after a confirmed closure', async () => {
  const s = await setup(true)
  s.setPR({ merged: false })
  const workspace = await s.collect()
  expect(workspace.input.reasons).toContain('bot-workspace')
  expect(workspace.input.blockers).not.toContain('open-pr')
  s.setPR({ state: 'open' })
  expect(await s.remove(workspace)).toMatchObject({ outcome: 'kept' })
  expect(existsSync(s.worktreePath)).toBe(true)
  s.setPR({ state: 'closed' })
  const closed = await s.collect()
  expect(await s.remove(closed)).toEqual({
    outcome: 'removed',
    reason: 'bot-workspace',
    branchKept: 'feature'
  })
  expect(existsSync(s.worktreePath)).toBe(false)
  expect(git(s.repoPath, ['rev-parse', 'refs/heads/feature'])).toBe(s.head)
})

it('keeps secondary reviews and unavailable provider reads even after a merged result was reused', async () => {
  const s = await setup(true)
  const reuse = new WorkspaceCleanupGitEvidenceReuse()
  const merged = await s.collect(reuse)
  expect(merged.input.git.merge?.mergedReview?.containsHead).toBe(true)
  expect(merged.input.blockers).not.toContain('open-pr')
  s.store.setWorktreeMeta(s.target, {
    linkedItems: [
      {
        type: 'pr',
        provider: 'gitea',
        number: 99,
        url: 'https://codeberg.org/cleanup/example/pulls/99'
      },
      {
        type: 'pr',
        provider: 'gitea',
        number: 100,
        url: 'https://other.example/cleanup/example/pulls/100'
      }
    ]
  })
  expect((await s.collect(reuse)).input.blockers).toContain('open-pr')
  s.store.setWorktreeMeta(s.target, {
    linkedItems: [
      {
        type: 'pr',
        provider: 'gitea',
        number: 99,
        url: 'https://codeberg.org/cleanup/example/pulls/99'
      }
    ]
  })
  s.failProvider()
  const unavailable = await s.collect(reuse)
  expect(unavailable.input.blockers).toContain('open-pr')
  expect(unavailable.input.git.merge?.mergedReview).toBeUndefined()
  expect(existsSync(s.worktreePath)).toBe(true)
  expect(git(s.repoPath, ['rev-parse', 'refs/heads/feature'])).toBe(s.head)
})

it('defers cached merge evidence when the provider read disappears after the Git budget is exhausted', async () => {
  const s = await setup(false)
  const reuse = new WorkspaceCleanupGitEvidenceReuse()
  const merged = await s.collect(reuse)
  expect(merged.input.git.merge?.mergedReview).toEqual({
    provider: 'gitea',
    number: 99,
    containsHead: true,
    headOid: s.head
  })
  const unchanged = await s.collect(reuse, 0)
  expect(unchanged.input.git.merge?.mergedReview?.containsHead).toBe(true)

  s.failProvider()
  const unavailable = await s.collect(reuse, 0)
  expect(unavailable.input.git.merge?.mergedReview).toBeUndefined()
  expect(unavailable.input.git.checkedAt).toBeNull()
  expect(unavailable.input.blockers).toContain('open-pr')
  expect(reuse.hasBacklog()).toBe(true)
  expect(evaluateWorkspaceCleanup(unavailable.input, unavailable.policy, s.now).action).toBe('keep')
  expect(existsSync(s.worktreePath)).toBe(true)
  expect(git(s.repoPath, ['rev-parse', 'refs/heads/feature'])).toBe(s.head)
})
