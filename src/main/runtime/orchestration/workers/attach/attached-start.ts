import type { OrcaRuntimeService } from '../../../orca-runtime'
import type { OrchestrationDb } from '../../db/orchestration-db'
import { OrchestrationError } from '../../orchestration-error'
import { WORKER_DISPATCH_WORKTREE_EXPR } from '../../db/worker-dispatch/worker-created-worktrees'
import {
  recordWorkerAttachment,
  type RecordedAttachment
} from '../../db/worker-dispatch/worker-attachment-store'
import type { AgentLaunchModeReceipt } from '../../../../../shared/agent-launch/contracts/agent-launch-intent'
import {
  makeReviewerSnapshot,
  removeReviewerSnapshot,
  type ReviewerSnapshot
} from './reviewer-snapshot'
import {
  DEFAULT_WORKER_ATTACH_ROLE,
  WORKER_ATTACH_ROLES,
  type WorkerAttachRole
} from '../../../../../shared/orchestration/workers/worker-attach-contract'
import { attachedLaunchEnv } from './attached-git-guard'
import {
  clearStartingReviewCloneSource,
  setStartingReviewCloneSource
} from '../../../../agent-launch/trust/review-clone-trust-source'
import { realpath } from 'node:fs/promises'
import { isAbsolute, join, relative } from 'node:path'
import { getAppEnvironment } from '../../../../../shared/app-lifecycle/app-environment'
import { transferRoot } from '../../transfer/worker-transfer-staging'

/** A reviewer or tester started on a copy of a worker on another host (worker-start params). */
export type AttachedCopy = {
  role: 'tester' | 'reviewer'
  parentDispatchId: string
  commit: string
  path: string
  repo: string
  ref: string
}

/** The start's params with the worktree (or snapshot) and the role's env it runs with, and what to
 *  record once its Dispatch exists; no attachment when the start names no --with. */
export type AttachedStart<P> = {
  params: P
  attachment: Omit<RecordedAttachment, 'dispatchId'> | null
  /** The launch mode it runs in (a tester or reviewer only in a terminal). */
  modeFor: (mode: AgentLaunchModeReceipt) => AgentLaunchModeReceipt
  /** Records the link once the start answered with its Dispatch. */
  record: (receipt: unknown) => void
  /** A start that failed: removes a reviewer's snapshot made for it, then rethrows. */
  fail: (error: unknown) => Promise<never>
}

function refused(message: string): OrchestrationError {
  return new OrchestrationError('invalid_argument', `${message} No effects were applied.`, {
    effectsApplied: false
  })
}

/** The worktree the parent worker runs in on this host. */
export function parentWorktreeId(db: OrchestrationDb, parentId: string): string {
  const row = db.db
    .prepare(
      `SELECT ${WORKER_DISPATCH_WORKTREE_EXPR} AS worktree_id FROM worker_dispatches WHERE dispatch_id = ?`
    )
    .get(parentId)
  if (!row) {
    throw new OrchestrationError(
      'dispatch_not_found',
      `No worker ${parentId} runs on this host to attach to. No effects were applied.`,
      { effectsApplied: false }
    )
  }
  if (typeof row.worktree_id !== 'string') {
    throw refused(`${parentId} has no worktree yet; attach once it started.`)
  }
  return row.worktree_id
}

/**
 * `worker-start --with <dispatch>` on the host that runs that worker (arch §10): a peer or tester
 * works in the parent's own worktree, a reviewer in a snapshot of it; testers and reviewers get the
 * read-only git guard and their own temp, cache and output directories in their launch env.
 */
export async function prepareAttachedStart<
  P extends {
    with?: string
    role?: string
    keep?: boolean
    worktree?: string
    terminal?: string
    attachedCopy?: AttachedCopy
  }
>(runtime: OrcaRuntimeService, db: OrchestrationDb, params: P): Promise<AttachedStart<P>> {
  if (params.attachedCopy) {
    return prepareAttachedCopyStart(runtime, db, params, params.attachedCopy)
  }
  const parentId = params.with
  if (!parentId) {
    return {
      params,
      attachment: null,
      modeFor: (mode) => mode,
      record: () => undefined,
      fail: async (error) => {
        throw error
      }
    }
  }
  if (params.terminal) {
    throw refused(
      "--with starts a new agent on the worker's worktree; it does not take --terminal."
    )
  }
  const role: WorkerAttachRole =
    WORKER_ATTACH_ROLES.find((r) => r === params.role) ?? DEFAULT_WORKER_ATTACH_ROLE
  const worktreeId = parentWorktreeId(db, parentId)
  if (params.worktree && params.worktree !== 'current' && params.worktree !== `id:${worktreeId}`) {
    throw refused("--with picks the worktree (its worker's); leave --worktree out.")
  }
  const guard = await attachedLaunchEnv(role)
  let worktree = `id:${worktreeId}`
  let snapshot: ReviewerSnapshot | null = null
  if (role === 'reviewer' && guard) {
    const parent = await runtime.showManagedTerminalWorkspace(worktree)
    snapshot = await makeReviewerSnapshot(runtime, parent.path, guard.dirs.root)
    setStartingReviewCloneSource(snapshot.workspaceId, worktreeId)
    worktree = `folder:${snapshot.workspaceId}`
  }
  const attachment = {
    parentDispatchId: parentId,
    role,
    keep: params.keep === true,
    environmentId: 'local',
    snapshotCommit: snapshot?.commit ?? null,
    snapshotPath: snapshot?.path ?? null,
    snapshotWorkspaceId: snapshot?.workspaceId ?? null,
    snapshotSourcePath: snapshot?.sourcePath ?? null,
    snapshotRef: snapshot?.ref ?? null
  }
  return {
    params: { ...params, worktree, ...(guard ? { attachEnv: guard.env } : {}) },
    attachment,
    modeFor: (mode) => workerModeForAttachment(mode, role),
    record: (receipt) => {
      recordStartedAttachment(db, attachment, receipt)
      if (snapshot) {
        clearStartingReviewCloneSource(snapshot.workspaceId)
      }
    },
    fail: async (error) => {
      if (snapshot) {
        clearStartingReviewCloneSource(snapshot.workspaceId)
        await removeReviewerSnapshot(runtime, snapshot)
      }
      throw error
    }
  }
}

/** A reviewer or tester of a worker on another host: its coordinator shared the worker's work
 *  here and made a review worktree of it in this host's transfer store. */
async function prepareAttachedCopyStart<
  P extends { keep?: boolean; worktree?: string; terminal?: string }
>(
  runtime: OrcaRuntimeService,
  db: OrchestrationDb,
  params: P,
  copy: AttachedCopy
): Promise<AttachedStart<P>> {
  if (params.terminal) {
    throw refused("--with starts a new agent on the worker's work; it does not take --terminal.")
  }
  await requireSharedReviewWorktree(runtime, params.worktree, copy)
  const guard = await attachedLaunchEnv(copy.role)
  const attachment = {
    parentDispatchId: copy.parentDispatchId,
    role: copy.role,
    keep: params.keep === true,
    environmentId: 'local',
    snapshotCommit: copy.commit,
    snapshotPath: copy.path,
    snapshotWorkspaceId: params.worktree?.slice('folder:'.length) ?? null,
    // The pinning ref is the share's own, in the transfer store: dropped with the review.
    snapshotSourcePath: copy.repo,
    snapshotRef: copy.ref
  }
  return {
    params: { ...params, ...(guard ? { attachEnv: guard.env } : {}) },
    attachment,
    modeFor: (mode) => workerModeForAttachment(mode, copy.role),
    record: (receipt) => recordStartedAttachment(db, attachment, receipt),
    fail: async (error) => {
      await removeReviewerSnapshot(runtime, {
        commit: copy.commit,
        path: copy.path,
        workspaceId: attachment.snapshotWorkspaceId ?? '',
        sourcePath: copy.repo,
        ref: copy.ref
      })
      throw error
    }
  }
}

/** The review worktree must be the folder workspace a share made in this host's transfer store:
 *  its removal when the agent ends deletes that folder. */
async function requireSharedReviewWorktree(
  runtime: OrcaRuntimeService,
  worktree: string | undefined,
  copy: AttachedCopy
): Promise<void> {
  const root = transferRoot(getAppEnvironment().getPath('userData'))
  const workspace = worktree?.startsWith('folder:')
    ? await runtime.showManagedTerminalWorkspace(worktree).catch(() => null)
    : null
  const real = await realpath(copy.path).catch(() => null)
  const reviews = await realpath(join(root, 'reviews')).catch(() => null)
  const rel = real && reviews ? relative(reviews, real) : '..'
  // The cleanup deletes the ref in the repo: only a share's ref in this host's transfer store.
  const repo = await realpath(copy.repo).catch(() => null)
  const store = await realpath(join(root, 'store.git')).catch(() => null)
  if (
    !workspace ||
    workspace.path !== copy.path ||
    rel === '' ||
    rel.startsWith('..') ||
    isAbsolute(rel) ||
    !repo ||
    repo !== store ||
    !/^refs\/orca\/shared\/[A-Za-z0-9._-]+\/[0-9]+$/.test(copy.ref) ||
    !/^[0-9a-f]{40}([0-9a-f]{24})?$/.test(copy.commit)
  ) {
    throw refused('This start names no review worktree shared to this host.')
  }
}

/** A tester's or reviewer's limits ride on its launch env, which only a terminal agent takes yet. */
export function workerModeForAttachment(
  mode: AgentLaunchModeReceipt,
  role: WorkerAttachRole
): AgentLaunchModeReceipt {
  if (role === 'peer' || mode.mode !== 'structured') {
    return mode
  }
  return {
    mode: 'terminal',
    preferred: mode.preferred,
    reason: 'attached_role_limits',
    detail: `This ${role} runs with read-only git, which only a terminal agent takes yet; started a terminal worker.`
  }
}

/** Records what the started Dispatch is attached to (once the start answered with it). */
export function recordStartedAttachment(
  db: OrchestrationDb,
  attachment: AttachedStart<unknown>['attachment'],
  receipt: unknown
): void {
  const dispatchId =
    typeof receipt === 'object' &&
    receipt !== null &&
    'dispatchId' in receipt &&
    typeof receipt.dispatchId === 'string'
      ? receipt.dispatchId
      : null
  if (attachment && dispatchId) {
    recordWorkerAttachment(db, { ...attachment, dispatchId })
  }
}
