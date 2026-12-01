import { execFileSync } from 'node:child_process'
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { Repo } from '../../../shared/repository/repo-types'
import { WORKSPACE_CLEANUP_RULE_GRACE_MS } from '../../../shared/workspace-cleanup/workspace-cleanup-evaluation'
import type { BotItemsStore } from '../../bots/bot-items-store'
import type { OrchestrationDb } from '../../runtime/orchestration/db/orchestration-db'

// Past the 1-hour grace window relative to real disk mtimes of freshly created temp git worktrees.
export const BOT_CLEANUP_NOW = Date.now() + WORKSPACE_CLEANUP_RULE_GRACE_MS + 60_000
export const BOT_CLEANUP_IDLE_AT = BOT_CLEANUP_NOW - WORKSPACE_CLEANUP_RULE_GRACE_MS - 120_000
export const BOT_STARTER_SESSION_ID = '11111111-1111-4111-8111-111111111111'
const WORKER_STARTED_ISO = new Date(BOT_CLEANUP_IDLE_AT + 5_000).toISOString()

export type BotCleanupGitFixture = {
  repo: Repo
  worktreeId: string
  worktreePath: string
  headOid: string
  root: string
}

export class BotCleanupTestResources {
  readonly tempDirs: string[] = []
  readonly openDbs: OrchestrationDb[] = []
  readonly openItemStores: BotItemsStore[] = []

  disposeAll(): void {
    while (this.openItemStores.length > 0) {
      this.openItemStores.pop()!.dispose()
    }
    while (this.openDbs.length > 0) {
      this.openDbs.pop()!.close()
    }
    while (this.tempDirs.length > 0) {
      rmSync(this.tempDirs.pop()!, { recursive: true, force: true })
    }
  }
}

function git(cwd: string, args: string[]): string {
  return execFileSync('git', args, {
    cwd,
    encoding: 'utf8',
    env: {
      ...process.env,
      GIT_AUTHOR_NAME: 'Test',
      GIT_AUTHOR_EMAIL: 'test@example.com',
      GIT_COMMITTER_NAME: 'Test',
      GIT_COMMITTER_EMAIL: 'test@example.com'
    }
  }).trim()
}

export function makeBotCleanupGitFixture(
  resources: BotCleanupTestResources,
  options: {
    branch?: string
    withRemote?: boolean
    commitFeature?: boolean
    pushFeature?: boolean
    mergeIntoMain?: boolean
    dirtyTracked?: boolean
    untrackedFile?: boolean
    ignoredEnvFile?: boolean
  } = {}
): BotCleanupGitFixture {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'orca-bot-cleanup-')))
  resources.tempDirs.push(root)
  const repoPath = join(root, 'repo')
  const worktreePath = join(root, 'wt-bot')
  const branch = options.branch ?? 'bot/task-1'
  execFileSync('git', ['init', '-b', 'main', repoPath], { encoding: 'utf8' })
  writeFileSync(join(repoPath, 'README.md'), 'init\n')
  writeFileSync(join(repoPath, '.gitignore'), '.env\n')
  git(repoPath, ['add', 'README.md', '.gitignore'])
  git(repoPath, ['commit', '-m', 'init'])
  if (options.withRemote) {
    const barePath = join(root, 'origin.git')
    execFileSync('git', ['init', '--bare', barePath], { encoding: 'utf8' })
    git(repoPath, ['remote', 'add', 'origin', barePath])
    git(repoPath, ['push', '-u', 'origin', 'main'])
  }
  git(repoPath, ['worktree', 'add', '-b', branch, worktreePath, 'main'])
  if (options.commitFeature) {
    writeFileSync(join(worktreePath, 'feature.txt'), 'bot work\n')
    git(worktreePath, ['add', 'feature.txt'])
    git(worktreePath, ['commit', '-m', 'bot feature'])
    if (options.pushFeature && options.withRemote) {
      git(worktreePath, ['push', '-u', 'origin', branch])
    }
    if (options.mergeIntoMain) {
      git(repoPath, ['merge', '--ff-only', branch])
      if (options.withRemote) {
        git(repoPath, ['push', 'origin', 'main'])
      }
    }
  }
  if (options.dirtyTracked) {
    writeFileSync(join(worktreePath, 'README.md'), 'edited locally\n')
  }
  if (options.untrackedFile) {
    writeFileSync(join(worktreePath, 'notes.txt'), 'unsaved\n')
  }
  if (options.ignoredEnvFile) {
    writeFileSync(join(worktreePath, '.env'), 'SECRET=1\n')
  }
  const headOid = git(worktreePath, ['rev-parse', 'HEAD'])
  const repo: Repo = {
    id: 'repo-1',
    path: repoPath,
    displayName: 'app',
    badgeColor: '#000',
    addedAt: 0
  }
  return { repo, worktreeId: `${repo.id}::${worktreePath}`, worktreePath, headOid, root }
}

export function seedBotWorkerDispatch(
  db: OrchestrationDb,
  args: {
    dispatchId: string
    worktreeId: string
    runId?: string
    taskId?: string
    workerState?: string
    dispatchStatus?: string
    releaseState?: string
    retainedReason?: string | null
    createdWorktree?: boolean
    startedByBot?: boolean
    originRef?: string | null
    assigneeSessionId?: string | null
    followUpOf?: string | null
    remoteAttachment?: boolean
  }
): void {
  const runId = args.runId ?? 'run-1'
  const taskId = args.taskId ?? `task-${args.dispatchId}`
  const effects = JSON.stringify(
    args.createdWorktree === false
      ? []
      : [{ kind: 'worktree', id: args.worktreeId, action: 'created_child' }]
  )
  db.db
    .prepare(
      `INSERT OR IGNORE INTO runs (id, objective, home_database, consumer_generation, legacy)
       VALUES (?, 'bot work', 'this_database', 1, 0)`
    )
    .run(runId)
  db.db
    .prepare(
      `INSERT OR IGNORE INTO tasks (id, run_id, spec, status) VALUES (?, ?, 'spec', 'completed')`
    )
    .run(taskId, runId)
  if (args.remoteAttachment) {
    db.db
      .prepare(
        `INSERT INTO remote_dispatch_attachments
           (dispatch_id, home_run_id, task_id, home_peer_fingerprint, protocol_version, runtime_epoch,
            state, stage, worktree_id, terminal_handle, effects)
         VALUES (?, ?, ?, 'peer-fp-1', 2, 'epoch-1', ?, 'released', ?, 'term-1', ?)`
      )
      .run(
        args.dispatchId,
        runId,
        taskId,
        args.workerState ?? 'succeeded',
        args.worktreeId,
        effects
      )
  } else {
    db.db
      .prepare(
        `INSERT INTO dispatch_contexts
           (id, run_id, task_id, contract_version, assignee_handle, assignee_orca_session_id,
            creator_orca_session_id, status, failure_count, depth, dispatched_at, origin_ref,
            follow_up_of_dispatch_id)
         VALUES (?, ?, ?, 1, 'term-1', ?, ?, ?, 0, 1, ?, ?, ?)`
      )
      .run(
        args.dispatchId,
        runId,
        taskId,
        args.assigneeSessionId ?? null,
        args.startedByBot === false ? null : BOT_STARTER_SESSION_ID,
        args.dispatchStatus ?? 'completed',
        WORKER_STARTED_ISO,
        args.originRef ?? null,
        args.followUpOf ?? null
      )
    db.db
      .prepare(
        `INSERT INTO worker_dispatches
           (dispatch_id, state, stage, worktree_id, agent_terminal_handle, effects, start_options)
         VALUES (?, ?, 'released', ?, 'term-1', ?, '{}')`
      )
      .run(args.dispatchId, args.workerState ?? 'succeeded', args.worktreeId, effects)
  }
  db.db
    .prepare(
      `INSERT INTO worker_terminal_resources
         (id, origin_dispatch_id, owner_dispatch_id, prior_owner_dispatch_ids, worktree_id,
          terminal_handle, ownership_state, release_state, retained_reason, created_at)
       VALUES (?, ?, ?, '[]', ?, 'term-1', 'owned', ?, ?, ?)`
    )
    .run(
      `res-${args.dispatchId}`,
      args.dispatchId,
      args.dispatchId,
      args.worktreeId,
      args.releaseState ?? 'released',
      args.retainedReason ?? null,
      WORKER_STARTED_ISO
    )
}
