import { homedir } from 'node:os'
import { join } from 'node:path'
import { z } from 'zod'
import { lazyZodSchema } from '../../../../../shared/schema/lazy-zod-schema'
import type { OrchestrationDb } from '../../db/orchestration-db'
import { readWorkerResumeSession } from '../../db/dispatch-context/worker-follow-up-lineage'
import {
  getSessionArchiveDispatch,
  recordSessionArchiveDispatch
} from '../../db/session-archive/session-archive-records'
import { parseRecordedWorkerLaunchOptions } from '../../../rpc/methods/orchestration/worker/start/launch/recorded-worker-launch-options'
import { archiveWorkerTurn, type WorkerTurnArchiveResult } from './session-archive-writer'
import { SESSION_ARCHIVE_DIR_ENV } from './session-archive-store'
import { hasTurnSnapshotListeners } from './turn-snapshot-hooks'
import { captureTurnSnapshotOnly } from './turn-snapshot-capture'
import type { AgentHistoryRoots } from './session-archive-transcript'
import { portableLaunchArgs } from './session-archive-launch-args'
import { getAppEnvironment } from '../../../../../shared/app-lifecycle/app-environment'
import { splitWorktreeIdForFilesystem } from '../../../../../shared/worktree/id'

// Enough to hand a resumed agent what it had not read yet; older mail is in its transcript.
const UNSENT_MAIL_LIMIT = 20

/** The shared history stores every account home on this host links its folders to. */
export function agentHistoryRoots(env: NodeJS.ProcessEnv = process.env): AgentHistoryRoots {
  const claudeHome = env.CLAUDE_CONFIG_DIR?.trim() || join(homedir(), '.claude')
  const codexHome = env.CODEX_HOME?.trim() || join(homedir(), '.codex')
  return {
    claudeProjects: join(claudeHome, 'projects'),
    codexSessions: join(codexHome, 'sessions')
  }
}

/**
 * Archiving runs on a host with a shared archive root, for a Dispatch a move placed here, and for
 * any worker another Orca placed here: that Orca pulls each turn so it can resume the worker
 * elsewhere if this host is lost, with no shared storage.
 */
export function archivesTurnsHere(db: OrchestrationDb, dispatchId: string): boolean {
  if (process.env[SESSION_ARCHIVE_DIR_ENV]?.trim()) {
    return true
  }
  if (getSessionArchiveDispatch(db, dispatchId) !== undefined) {
    return true
  }
  const taskId = db.dispatches.getDispatchContextById(dispatchId)?.task_id
  const runId = taskId ? db.tasks.getTask(taskId)?.run_id : undefined
  return runId !== undefined && db.peerRuns.getPeerRun(runId) !== undefined
}

/** A worker of this host rests at a turn fence: archive the turn. Errors are recorded, never thrown. */
export async function archiveTurnAtFence(
  getDb: () => OrchestrationDb | null,
  dispatchId: string,
  stillAtFence: () => boolean,
  moveBasis?: readonly string[]
): Promise<WorkerTurnArchiveResult | null> {
  const db = getDb()
  if (!db) {
    return null
  }
  if (!archivesTurnsHere(db, dispatchId)) {
    if (hasTurnSnapshotListeners()) {
      await snapshotOnly(db, dispatchId, stillAtFence)
    }
    return null
  }
  const dispatch = db.dispatches.getDispatchContextById(dispatchId)
  const worker = db.workerDispatches.getWorkerDispatch(dispatchId)
  const session = readWorkerResumeSession(
    db.workerTerminals.getWorkerTerminalResourceByOwner(dispatchId)
  )
  if (!dispatch || !worker?.worktree_id || !session) {
    return null
  }
  if (!getSessionArchiveDispatch(db, dispatchId)) {
    recordSessionArchiveDispatch(db, dispatchId, dispatch.task_id, 0)
  }
  // A worktree's id is `<repoId>::<path>`; a folder workspace has no git work to carry.
  const worktreePath = splitWorktreeIdForFilesystem(worker.worktree_id)?.worktreePath
  if (!worktreePath) {
    return null
  }
  const options = parseRecordedWorkerLaunchOptions(worker.start_options)
  return archiveWorkerTurn({
    db,
    userDataPath: getAppEnvironment().getPath('userData'),
    roots: agentHistoryRoots(),
    dispatchId,
    worktreePath,
    baseBranch: recordedStartOption(worker.start_options, 'baseBranch'),
    repoSelector:
      recordedStartOption(worker.start_options, 'repo') ??
      getSessionArchiveDispatch(db, dispatchId)?.repo_selector ??
      null,
    launch: {
      agent: session.agent,
      model: options.model ?? null,
      effort: options.effort ?? null,
      accountRef: null,
      // Flags only: its command and env name this host's paths and accounts.
      agentArgs: portableLaunchArgs(session.launchConfig?.agentArgs)
    },
    session,
    unsentMail: readUnsentMail(db, dispatchId),
    stillAtFence,
    ...(moveBasis ? { moveBasis } : {})
  })
}

const RecordedPlacement = lazyZodSchema(() =>
  z.object({
    baseBranch: z.string().min(1).nullable().optional().catch(null),
    repo: z.string().min(1).nullable().optional().catch(null)
  })
)

async function snapshotOnly(
  db: OrchestrationDb,
  dispatchId: string,
  stillAtFence: () => boolean
): Promise<void> {
  const dispatch = db.dispatches.getDispatchContextById(dispatchId)
  const worker = db.workerDispatches.getWorkerDispatch(dispatchId)
  const worktreePath = worker?.worktree_id
    ? splitWorktreeIdForFilesystem(worker.worktree_id)?.worktreePath
    : undefined
  if (dispatch && worker && worktreePath) {
    await captureTurnSnapshotOnly({
      dispatchId,
      taskId: dispatch.task_id,
      worktreePath,
      baseBranch: recordedStartOption(worker.start_options, 'baseBranch'),
      stillAtFence
    })
  }
}

export function recordedStartOption(raw: string, key: 'baseBranch' | 'repo'): string | null {
  try {
    const parsed = RecordedPlacement.safeParse(JSON.parse(raw))
    return parsed.success ? (parsed.data[key] ?? null) : null
  } catch {
    return null
  }
}

function readUnsentMail(db: OrchestrationDb, dispatchId: string) {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the SELECT names exactly these three columns.
  const rows = db.db
    .prepare(
      `SELECT id, subject, body FROM messages
        WHERE to_handle = ? AND read = 0 ORDER BY sequence LIMIT ?`
    )
    .all(`dispatch:${dispatchId}`, UNSENT_MAIL_LIMIT) as {
    id: string
    subject: string | null
    body: string | null
  }[]
  return rows.map((row) => ({ id: row.id, subject: row.subject ?? '', body: row.body ?? '' }))
}
