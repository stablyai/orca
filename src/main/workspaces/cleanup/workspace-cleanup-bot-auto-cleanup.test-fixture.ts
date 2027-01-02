import { execFileSync } from 'node:child_process'
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, vi } from 'vitest'

import type { PRInfo } from '../../../shared/github/pull-requests/pull-request-types'
import type { Repo } from '../../../shared/repository/repo-types'
import { getDefaultPersistedState } from '../../../shared/orca-profiles/constants'
import type { RuntimeWorktreePsSummary } from '../../../shared/worktree/catalog/runtime-worktree-contracts'
import { composeWorktreeHostIdentity } from '../../../shared/worktree/host-qualified-identity'
import { canonicalWorktreeIdentity } from '../../../shared/worktree/identity'
import type { WorktreeMeta } from '../../../shared/worktree/meta-types'

import { WORKSPACE_CLEANUP_RULE_GRACE_MS } from '../../../shared/workspace-cleanup/workspace-cleanup-evaluation'
import type { OrchestrationDb } from '../../runtime/orchestration/db/orchestration-db'

import { LOCAL_EXECUTION_HOST_ID } from '../../../shared/execution-host/execution-host'
import { mergeWorktreeMetaForWrite } from '../../persistence/loading-store/worktree-metadata/worktree-meta-write-normalization'
import { LocalPtyProvider } from '../../providers/local-pty/local-pty-provider'
import { partialRuntimeStore } from '../../runtime/construction/test-context/runtime-store-partial-fixture'
import { OrcaRuntimeService } from '../../runtime/orca-runtime'
import type { WorkspaceCleanupRules } from '../../../shared/workspace-cleanup/workspace-cleanup-policy'
import { WorkspaceCleanupRunner } from './workspace-cleanup-runner'
import {
  closeWorktreeRemovalRecords,
  setWorktreeRemovalRecordsDirectory
} from '../removal/worktree-removal-table'

export const DAY_MS = 24 * 60 * 60 * 1000

export const NOW = 1_800_000_000_000
export const OLD_ACTIVITY = NOW - WORKSPACE_CLEANUP_RULE_GRACE_MS - 60_000
const tempDirs: string[] = []
export const openDbs: { close: () => void }[] = []

export function makeTempDir(prefix: string): string {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), prefix)))
  tempDirs.push(dir)
  return dir
}

export function testGitEnv(): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    GIT_AUTHOR_NAME: 'Test',
    GIT_AUTHOR_EMAIL: 'test@example.com',
    GIT_COMMITTER_NAME: 'Test',
    GIT_COMMITTER_EMAIL: 'test@example.com'
  }
  delete env.GIT_DIR
  delete env.GIT_WORK_TREE
  delete env.GIT_INDEX_FILE
  delete env.GIT_COMMON_DIR
  delete env.GIT_OBJECT_DIRECTORY
  delete env.GIT_ALTERNATE_OBJECT_DIRECTORIES
  return env
}

export function git(cwd: string, args: string[]): string {
  return execFileSync('git', args, {
    cwd,
    encoding: 'utf8',
    env: testGitEnv()
  }).trim()
}

export function createRealGitRepoAndWorktree(options?: {
  branch?: string
  commitFeature?: boolean
  pushToRemote?: boolean
}): { repo: Repo; worktreePath: string; worktreeId: string } {
  const root = makeTempDir('orca-bot-cleanup-')
  const remotePath = join(root, 'remote.git')
  const repoPath = join(root, 'repo')
  const worktreePath = join(root, 'wt-bot')
  const branch = options?.branch ?? 'bot/task-1'
  const env = testGitEnv()
  execFileSync('git', ['init', '--bare', remotePath], { encoding: 'utf8', env })
  execFileSync('git', ['init', '-b', 'main', repoPath], { encoding: 'utf8', env })
  writeFileSync(join(repoPath, 'README.md'), 'init\n')
  git(repoPath, ['add', 'README.md'])
  git(repoPath, ['commit', '-m', 'init'])
  git(repoPath, ['remote', 'add', 'origin', remotePath])
  git(repoPath, ['push', '-u', 'origin', 'main'])
  git(repoPath, ['worktree', 'add', '-b', branch, worktreePath, 'main'])
  if (options?.commitFeature) {
    writeFileSync(join(worktreePath, 'feature.txt'), 'bot change\n')
    git(worktreePath, ['add', 'feature.txt'])
    git(worktreePath, ['commit', '-m', 'bot work'])
  }
  if (options?.pushToRemote) {
    git(worktreePath, ['push', '-u', 'origin', branch])
  }
  const repo: Repo = {
    id: 'repo-1',
    path: repoPath,
    displayName: 'app',
    badgeColor: '#000',
    addedAt: 0
  }
  return { repo, worktreePath, worktreeId: `${repo.id}::${worktreePath}` }
}

export function makeSummary(args: {
  worktreeId: string
  repoId: string
  path: string
  branch: string
}): RuntimeWorktreePsSummary {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test fixture stub provides the subset of fields exercised by this test.
  return {
    workspaceKind: 'git',
    worktreeId: args.worktreeId,
    repoId: args.repoId,
    path: args.path,
    displayName: 'bot-wt',
    branch: args.branch,
    isMainWorktree: false,
    isPinned: false,
    isActive: false,
    isArchived: false,
    createdAt: OLD_ACTIVITY - 60_000,
    lastActivityAt: OLD_ACTIVITY,
    unverifiableTerminalCount: 0,
    agents: []
  } as unknown as RuntimeWorktreePsSummary
}

export function makePR(overrides: Partial<PRInfo> = {}): PRInfo {
  return {
    number: 42,
    title: 'Bot PR',
    state: 'merged',
    url: 'https://github.com/org/repo/pull/42',
    checksStatus: 'success',
    updatedAt: '',
    mergeable: 'UNKNOWN',
    ...overrides
  }
}

export function seedSettledBotWorker(
  db: OrchestrationDb,
  dispatchId: string,
  worktreeId: string
): void {
  db.db.prepare(`INSERT OR IGNORE INTO runs (id, objective) VALUES ('run-1', 'bot work')`).run()
  db.db
    .prepare(
      `INSERT INTO dispatch_contexts (id, run_id, task_id, assignee_handle, status, origin_ref)
       VALUES (?, 'run-1', ?, ?, 'completed', 'bot-item:item-1')`
    )
    .run(dispatchId, `task-${dispatchId}`, `worker:${dispatchId}`)
  db.db
    .prepare(
      `INSERT INTO worker_dispatches (dispatch_id, state, worktree_id, agent_terminal_handle, effects)
       VALUES (?, 'succeeded', ?, ?, ?)`
    )
    .run(
      dispatchId,
      worktreeId,
      `worker:${dispatchId}`,
      JSON.stringify([{ kind: 'worktree', id: worktreeId, action: 'created_child' }])
    )
  const createdAt = new Date(OLD_ACTIVITY - 30_000).toISOString().replace('T', ' ').slice(0, 19)
  db.db
    .prepare(
      `INSERT INTO worker_terminal_resources (
         id, origin_dispatch_id, owner_dispatch_id, worktree_id, terminal_handle,
         ownership_state, release_state, created_at
       ) VALUES (?, ?, ?, ?, ?, 'released', 'released', ?)`
    )
    .run(`res-${dispatchId}`, dispatchId, dispatchId, worktreeId, `worker:${dispatchId}`, createdAt)
}

export function metadataWithRemoteLegacyOwner(repo: Repo, worktreeId: string) {
  const state = getDefaultPersistedState(repo.path)
  const remote: WorktreeMeta = {
    hostId: 'ssh:other-host',
    instanceId: 'remote-instance',
    displayName: 'Remote worktree',
    comment: '',
    linkedIssue: null,
    linkedPR: null,
    linkedLinearIssue: null,
    isArchived: false,
    isUnread: false,
    isPinned: false,
    sortOrder: 0,
    lastActivityAt: OLD_ACTIVITY
  }
  const local: WorktreeMeta = {
    ...remote,
    hostId: LOCAL_EXECUTION_HOST_ID,
    instanceId: 'local-instance',
    displayName: 'Local automation worktree',
    automationProvenance: {
      kind: 'created-by-automation',
      automationId: 'local-automation',
      automationRunId: 'local-run',
      automationNameSnapshot: 'Local automation',
      automationRunTitleSnapshot: 'Local per-run worktree',
      executionTargetType: 'local',
      executionTargetId: LOCAL_EXECUTION_HOST_ID,
      projectId: repo.id,
      repoId: repo.id,
      createdAt: OLD_ACTIVITY
    }
  }
  const localKey = canonicalWorktreeIdentity({
    worktreeId,
    executionHostId: LOCAL_EXECUTION_HOST_ID,
    instanceId: local.instanceId!
  })
  state.worktreeMeta[worktreeId] = remote
  state.worktreeMetaByIdentity = { [localKey]: local }
  state.worktreeIdentityAliases = {
    [composeWorktreeHostIdentity(LOCAL_EXECUTION_HOST_ID, worktreeId)]: [localKey]
  }
  return state
}

export async function withHiddenExternalCleanupHarness<T>(
  args: {
    repo: Repo
    workspaceDir: string
    globalRules: WorkspaceCleanupRules
    initialMeta?: [string, WorktreeMeta][]
    historyPrefix: string
    advanceDays?: number
  },
  fn: (harness: {
    store: ReturnType<typeof partialRuntimeStore>
    runtime: OrcaRuntimeService
    runner: WorkspaceCleanupRunner
  }) => Promise<T>
): Promise<T> {
  const meta = new Map<string, WorktreeMeta>(args.initialMeta)
  const store = partialRuntimeStore({
    getProjects: () => [],
    getProjectGroups: () => [],
    getRepos: () => [args.repo],
    getRepo: (id) => (id === args.repo.id ? args.repo : undefined),
    getSettings: () => ({
      workspaceDir: args.workspaceDir,
      nestWorkspaces: true,
      workspaceCleanupPolicy: args.globalRules
    }),
    getWorktreeMeta: (id) => meta.get(id),
    getAllWorktreeMeta: () => Object.fromEntries(meta),
    removeWorktreeMeta: (target) => {
      meta.delete(target.id)
    },
    setWorktreeMeta: (target, updates) => {
      const row = mergeWorktreeMetaForWrite(meta.get(target.id), {
        ...updates,
        hostId: target.hostId
      })
      meta.set(target.id, row)
      return row
    }
  })
  const provider = new LocalPtyProvider()
  const runtime = new OrcaRuntimeService(store, undefined, { getLocalProvider: () => provider })
  runtime.parts.ptyHost.setPtyController({
    write: () => false,
    kill: () => false,
    getForegroundProcess: async () => null,
    listProcesses: async () => []
  })
  const historyDirectory = makeTempDir(args.historyPrefix)
  const runner = new WorkspaceCleanupRunner({ store, runtime, historyDirectory })
  setWorktreeRemovalRecordsDirectory(historyDirectory)
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(Date.now() + (args.advanceDays ?? 20) * DAY_MS)
  try {
    return await fn({ store, runtime, runner })
  } finally {
    runner.stop()
    await closeWorktreeRemovalRecords()
    setWorktreeRemovalRecordsDirectory(null)
    vi.useRealTimers()
  }
}

afterEach(() => {
  while (openDbs.length > 0) {
    openDbs.pop()!.close()
  }
  while (tempDirs.length > 0) {
    rmSync(tempDirs.pop()!, { recursive: true, force: true })
  }
})
