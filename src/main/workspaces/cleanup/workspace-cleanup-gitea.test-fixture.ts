import { execFileSync } from 'node:child_process'
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { vi } from 'vitest'
import type { RawGiteaPullRequest } from '../../gitea/pull-request-mappers'
import { Store } from '../../persistence/loading-store/store'
import { closeTestStores, createSqliteTestStore } from '../../persistence/persistence-test-harness'
import { OrcaRuntimeService } from '../../runtime/orca-runtime'
import { WorkspaceLifecycleQueue } from '../../runtime/workspaces/lifecycle/workspace-lifecycle-queue'
import { inProcessBotsDbWorkerClient } from '../../bots/bot-work-worker.test-fixture'
import type { BotsDbWorkerClient } from '../../bots/db-worker/bots-db-worker-client'
import { closeBotsDbStores } from '../../bots/db-worker/bots-db-worker-entry'
import { LocalPtyProvider } from '../../providers/local-pty/local-pty-provider'
import { OrchestrationDb } from '../../runtime/orchestration/db/orchestration-db'
import { installRealWorkerThreadChildProcesses } from '../../worker-thread-child-process/worker-thread-child-process-real.test-fixtures'
import { hostWorktreeTarget } from '../../../shared/worktree/host-qualified-identity'
import { composeWorktreeId } from '../../../shared/worktree/id'
import { HEADLESS_RUNTIME_WINDOW_ID } from '../../../shared/remote-runtime/session-graph/runtime-session-contracts'
import { getDefaultWorkspaceCleanupRules } from '../../../shared/workspace-cleanup/workspace-cleanup-policy'
import { evaluateWorkspaceCleanup } from '../../../shared/workspace-cleanup/workspace-cleanup-evaluation'
import type {
  WorkspaceCleanupGitEvidencePass,
  WorkspaceCleanupGitEvidenceReuse
} from '../../ipc/workspace-cleanup/workspace-cleanup-git-evidence-reuse'
import { collectWorkspaceCleanupWorkspaces } from './workspace-cleanup-run-evidence'
import { removeWorkspacesForCleanup } from './workspace-cleanup-removal-step'
import {
  closeWorktreeRemovalRecords,
  setWorktreeRemovalRecordsDirectory
} from '../removal/worktree-removal-table'

const { requestGitea, profile } = vi.hoisted(() => ({
  requestGitea: vi.fn<(baseUrl: string, path: string) => Promise<unknown>>(),
  profile: { dir: '' }
}))
vi.mock('../../gitea/api-request', () => ({ requestJsonAtBase: requestGitea }))
vi.mock('../../orca-profiles/profile-storage-paths', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  getProfileUserDataPath: () => profile.dir
}))

installRealWorkerThreadChildProcesses()

const roots: string[] = []
const dbs: OrchestrationDb[] = []
const clients: BotsDbWorkerClient[] = []
const runtimes: OrcaRuntimeService[] = []

class CleanupRuntime extends OrcaRuntimeService {
  override readonly workspaceLifecycle = new WorkspaceLifecycleQueue()
  protected override createBotsDbWorkerClient() {
    const client = inProcessBotsDbWorkerClient()
    clients.push(client)
    return client
  }
}

export async function disposeGiteaCleanupFixtures() {
  await closeWorktreeRemovalRecords()
  setWorktreeRemovalRecordsDirectory(null)
  vi.restoreAllMocks()
  vi.unstubAllEnvs()
  requestGitea.mockReset()
  runtimes.splice(0).forEach((runtime) => runtime.botItems.dispose())
  clients.splice(0).forEach((client) => client.dispose())
  closeBotsDbStores()
  dbs.splice(0).forEach((db) => db.close())
  await closeTestStores()
  roots.splice(0).forEach((root) => rmSync(root, { recursive: true, force: true }))
}

export function git(cwd: string, args: string[]): string {
  return execFileSync(
    'git',
    ['-c', 'user.name=Test', '-c', 'user.email=test@example.com', ...args],
    {
      cwd,
      encoding: 'utf8'
    }
  ).trim()
}

export async function createGiteaCleanupFixture(
  bot: boolean,
  idleDays = 0,
  webBaseUrl = 'https://codeberg.org'
) {
  const day = 24 * 60 * 60 * 1000
  const now = Date.now() + (idleDays > 0 ? (idleDays + 1) * day : 2 * 60 * 60 * 1000)
  vi.spyOn(Date, 'now').mockReturnValue(now)
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'orca-gitea-cleanup-')))
  roots.push(root)
  const repoPath = join(root, 'repo')
  execFileSync('git', ['init', repoPath])
  git(repoPath, ['checkout', '-b', 'main'])
  git(repoPath, ['config', 'maintenance.auto', 'false'])
  git(repoPath, ['config', 'gc.auto', '0'])
  git(repoPath, ['remote', 'add', 'origin', `${webBaseUrl}/cleanup/example.git`])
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
  profile.dir = join(root, 'profile')
  const store = createSqliteTestStore(Store, { dataFile: join(profile.dir, 'data.json') })
  setWorktreeRemovalRecordsDirectory(join(root, 'profile'))
  const repo = { id: 'forge', path: repoPath, displayName: 'Forgejo', badgeColor: '', addedAt: 0 }
  store.addRepo(repo)
  const worktreeId = composeWorktreeId(repo.id, worktreePath)
  const target = hostWorktreeTarget({ id: worktreeId, hostId: 'local' })
  const activity = {
    createdAt: now - (idleDays > 0 ? (idleDays + 1) * day : 4 * 60 * 60 * 1000),
    lastActivityAt: now - (idleDays > 0 ? idleDays * day : 3 * 60 * 60 * 1000)
  }
  store.setWorktreeMeta(target, { linkedGiteaPR: 99, ...activity })
  const provider = new LocalPtyProvider()
  const runtime = new CleanupRuntime(store, undefined, { getLocalProvider: () => provider })
  runtimes.push(runtime)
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
    html_url: `${webBaseUrl}/cleanup/example/pulls/99`,
    head: { sha: head, ref: 'feature' },
    updated_at: new Date(now).toISOString()
  }
  let unavailable = false
  let once = false
  let answered = false
  requestGitea.mockImplementation(async (baseUrl, path) => {
    if (unavailable || baseUrl !== `${webBaseUrl}/api/v1`) {
      throw new Error('provider unavailable')
    }
    const match = /^\/repos\/cleanup\/example\/pulls\/(\d+)$/.exec(path)
    if (match) {
      if (once && answered) {
        throw new Error('provider unavailable')
      }
      answered = true
      const number = Number(match[1])
      return number === 99
        ? pr
        : { ...pr, number, html_url: `${webBaseUrl}/cleanup/example/pulls/${number}` }
    }
    if (path === `/repos/cleanup/example/commits/${head}/status`) {
      return { statuses: [] }
    }
    throw new Error(`Unexpected provider resource: ${path}`)
  })
  const rules = {
    ...getDefaultWorkspaceCleanupRules(),
    merged: { enabled: true },
    unchanged: { enabled: idleDays > 0, afterDays: 1 }
  }
  const collectSelected = async (
    ids: string[],
    reuse?: WorkspaceCleanupGitEvidenceReuse,
    readBudget?: number,
    suppliedPass?: WorkspaceCleanupGitEvidencePass
  ) => {
    const pass = suppliedPass ?? reuse?.beginPass({ reuse: true, now, readBudget })
    const workspaces = await collectWorkspaceCleanupWorkspaces({
      store,
      runtime,
      globalRules: rules,
      now,
      onlyWorktreeIds: new Set(ids),
      gitEvidenceReuse: pass,
      readPairedFolderChildren: async () => ({ complete: true, children: [] })
    })
    pass?.commit(ids)
    return workspaces
  }
  const collect = async (reuse?: WorkspaceCleanupGitEvidenceReuse, readBudget?: number) => {
    const workspaces = await collectSelected([worktreeId], reuse, readBudget)
    const workspace = workspaces.find((entry) => entry.ref.worktreeId === worktreeId)
    if (!workspace) {
      throw new Error('cleanup did not list the real worktree')
    }
    return workspace
  }
  const removeSelected = async (workspaces: Awaited<ReturnType<typeof collectSelected>>) => {
    const removals = workspaces.map((workspace) => {
      const decision = evaluateWorkspaceCleanup(workspace.input, workspace.policy, now)
      if (decision.action !== 'delete') {
        throw new Error(`workspace not eligible: ${JSON.stringify(decision)}`)
      }
      return { workspace, ref: workspace.ref, reason: decision.reason }
    })
    return removeWorkspacesForCleanup({
      runtime,
      store,
      globalRules: () => rules,
      now: () => now,
      removals
    })
  }
  const remove = async (workspace: Awaited<ReturnType<typeof collect>>) =>
    (await removeSelected([workspace]))[0]!.outcome
  const addWorktree = (number: number, name: string) => {
    const checkout = join(root, name)
    git(repoPath, ['worktree', 'add', '-b', name, checkout, 'feature'])
    const path = git(checkout, ['rev-parse', '--show-toplevel'])
    const id = composeWorktreeId(repo.id, path)
    const target = hostWorktreeTarget({ id, hostId: 'local' })
    store.setWorktreeMeta(target, { linkedGiteaPR: number, ...activity })
    return { id, path, target }
  }
  return {
    runtime,
    store,
    repo,
    root,
    rules,
    collectSelected,
    collectUsingPass: async (pass: WorkspaceCleanupGitEvidencePass) =>
      (await collectSelected([worktreeId], undefined, undefined, pass))[0]!,
    removeSelected,
    addWorktree,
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
    failProvider: (failed = true) => {
      unavailable = failed
    },
    respondToReviewOnce: () => {
      once = true
      answered = false
    }
  }
}
