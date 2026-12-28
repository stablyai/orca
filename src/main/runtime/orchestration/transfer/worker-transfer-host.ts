import { mkdir, realpath, rm } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import type { OrcaRuntimeService } from '../../orca-runtime'
import { getAppEnvironment } from '#shared/app-lifecycle/app-environment'
import { gitExecFileAsync } from '../../../git/command-runner/git-exec-file'
import { OrchestrationError } from '../orchestration-error'
import { parentWorktreeId } from '../workers/attach/attached-start'
import { reviewsGroupId } from '../workers/attach/reviewer-snapshot'
import { recordedStartOption } from '../workers/session-archive/worker-turn-archiving'
import {
  SHARED_REF_PREFIX,
  transferLabel,
  type WorkerTransferKind
} from '#shared/orchestration/transfer/worker-transfer-contract'
import {
  discardStaged,
  openOutgoing,
  publishOutgoing,
  TransferTooLargeError,
  transferRoot,
  verifiedIncoming
} from './worker-transfer-staging'
import {
  cloneForReview,
  fetchBundle,
  heldCommits,
  packCommits,
  shareBases,
  transferStoreRepo,
  NothingToShareError
} from './worker-transfer-git'
import { collectSendFiles, packFiles, TransferPathError } from './worker-transfer-files'
import { landInInbox } from './worker-transfer-inbox'

/** Mail Orca writes about a transfer; never an agent's own. */
export const TRANSFER_MAIL_SENDER = 'orca:transfers'

export function userDataPath(): string {
  return getAppEnvironment().getPath('userData')
}

type HostRuntime = OrcaRuntimeService

function refused(code: string, message: string): OrchestrationError {
  return new OrchestrationError(code, `${message} No effects were applied.`, {
    effectsApplied: false
  })
}

/** The worktree a worker on this host runs in. */
export async function dispatchWorktreePath(
  runtime: HostRuntime,
  dispatchId: string
): Promise<string> {
  const worktreeId = parentWorktreeId(runtime.parts.orchestration.getOrchestrationDb(), dispatchId)
  const workspace = await runtime.parts.catalog.showManagedTerminalWorkspace(`id:${worktreeId}`)
  return workspace.path
}

async function isGitRepo(path: string): Promise<boolean> {
  return gitExecFileAsync(['rev-parse', '--git-dir'], { cwd: path }).then(
    () => true,
    () => false
  )
}

/** The repository commits for a worker land in: its worktree's, or this host's transfer store. */
async function targetRepo(runtime: HostRuntime, dispatchId: string | null): Promise<string> {
  if (dispatchId) {
    const path = await dispatchWorktreePath(runtime, dispatchId)
    if (!(await isGitRepo(path))) {
      throw refused('invalid_argument', `${dispatchId}'s workspace is not a git repository.`)
    }
    return path
  }
  return transferStoreRepo(transferRoot(userDataPath()))
}

export async function hostShareBases(
  runtime: HostRuntime,
  params: { dispatch: string; since?: string | null }
): Promise<{ bases: string[] }> {
  const repo = await dispatchWorktreePath(runtime, params.dispatch)
  if (!(await isGitRepo(repo))) {
    throw refused('invalid_argument', `${params.dispatch}'s workspace is not a git repository.`)
  }
  const worker = runtime.parts.orchestration
    .getOrchestrationDb()
    .workerDispatches.getWorkerDispatch(params.dispatch)
  const baseRef = worker ? recordedStartOption(worker.start_options, 'baseBranch') : null
  return { bases: await shareBases(repo, params.since ?? null, baseRef) }
}

export async function hostHeldCommits(
  runtime: HostRuntime,
  params: { dispatch: string | null; commits: string[]; repo?: string }
): Promise<{ held: string[] }> {
  if (params.repo) {
    // A move asks before its seal: what the target's project holds or can fetch is left out.
    const { path } = await runtime.showRepo(params.repo)
    return { held: await heldCommits(path, params.commits, { fetch: true }) }
  }
  const repo = await targetRepo(runtime, params.dispatch)
  return { held: await heldCommits(repo, params.commits) }
}

export type HostPack = {
  bytes: number
  sha256: string
  tip: string | null
  commitCount: number
  files: string[]
  skipped: string[]
}

/** Packs a worker's commits or files here and stages the pack for reading in chunks. */
export async function hostPack(
  runtime: HostRuntime,
  params: {
    transferId: string
    dispatch: string
    kind: WorkerTransferKind
    basis?: string[]
    includeUncommitted?: boolean
    resend?: boolean
    paths?: string[]
    maxBytes: number
  }
): Promise<HostPack> {
  const worktree = await dispatchWorktreePath(runtime, params.dispatch)
  const dir = await openOutgoing(userDataPath(), params.transferId)
  try {
    const packed =
      params.kind === 'commits'
        ? await packCommitsStep(worktree, dir, params)
        : await packFilesStep(worktree, dir, params.paths ?? [])
    const { bytes, sha256 } = await publishOutgoing(
      params.transferId,
      dir,
      packed.file,
      params.maxBytes
    )
    return { bytes, sha256, ...packed.summary }
  } catch (error) {
    await discardStaged(params.transferId)
    await rm(dir, { recursive: true, force: true })
    if (error instanceof NothingToShareError) {
      throw refused('nothing_to_share', error.message)
    }
    if (error instanceof TransferPathError) {
      throw refused('path_refused', error.message)
    }
    if (error instanceof TransferTooLargeError) {
      throw refused('transfer_too_large', error.message)
    }
    throw error
  }
}

async function packCommitsStep(
  worktree: string,
  dir: string,
  params: { transferId: string; basis?: string[]; includeUncommitted?: boolean; resend?: boolean }
) {
  if (!(await isGitRepo(worktree))) {
    throw refused('invalid_argument', "The worker's workspace is not a git repository.")
  }
  const packed = await packCommits(worktree, dir, params.transferId, {
    basis: params.basis ?? [],
    includeUncommitted: params.includeUncommitted === true,
    resend: params.resend === true
  })
  return {
    file: packed.file,
    summary: {
      tip: packed.tip,
      commitCount: packed.commitCount,
      files: [],
      skipped: packed.excluded
    }
  }
}

async function packFilesStep(worktree: string, dir: string, paths: string[]) {
  const { files, skipped } = await collectSendFiles(worktree, paths)
  if (files.length === 0) {
    throw new TransferPathError('The paths name no regular files.')
  }
  const file = await packFiles(await realpath(worktree), files, dir)
  return { file, summary: { tip: null, commitCount: 0, files, skipped } }
}

export type HostApplied = {
  ref: string | null
  inbox: string | null
  reviewWorkspaceId: string | null
  reviewPath: string | null
  repo: string | null
}

/** Checks a received pack and lands it: commits on a shared ref (and a review clone), files in
 *  the target's inbox; then mails the target worker. */
export async function hostApply(
  runtime: HostRuntime,
  params: {
    transferId: string
    packId: string
    kind: WorkerTransferKind
    dispatch: string | null
    fromDispatch: string
    fromName: string
    seq: number
    tip: string | null
    files: string[]
    review: boolean
    reviewName?: string
    mail?: { subject: string; body: string }
  }
): Promise<HostApplied> {
  try {
    const { dir, file } = await verifiedIncoming(params.transferId)
    const label = transferLabel(params.fromDispatch)
    const applied =
      params.kind === 'commits'
        ? await applyCommits(runtime, params, file, label)
        : await applyFiles(runtime, params, file, dir, label)
    if (params.dispatch && params.mail) {
      mailWorker(runtime, params.dispatch, params.mail)
    }
    return applied
  } finally {
    await discardStaged(params.transferId)
  }
}

async function applyCommits(
  runtime: HostRuntime,
  params: {
    packId: string
    dispatch: string | null
    seq: number
    tip: string | null
    review: boolean
    reviewName?: string
  },
  file: string,
  label: string
): Promise<HostApplied> {
  if (!params.tip) {
    throw refused('invalid_argument', 'A commits transfer names its tip.')
  }
  const repo = await targetRepo(runtime, params.dispatch)
  const ref = `${SHARED_REF_PREFIX}/${label}/${params.seq}`
  await fetchBundle(repo, file, params.packId, ref, params.tip)
  if (!params.review) {
    return { ref, inbox: null, reviewWorkspaceId: null, reviewPath: null, repo }
  }
  const root = params.dispatch
    ? join(dirname(repo), '.orca-reviews')
    : join(transferRoot(userDataPath()), 'reviews')
  await mkdir(root, { recursive: true })
  const path = join(root, `shared-${label}-${params.seq}-${params.tip.slice(0, 8)}`)
  await cloneForReview(repo, path, params.tip)
  const workspace = await runtime.createFolderWorkspace({
    projectGroupId: await reviewsGroupId(runtime, root),
    name: params.reviewName ?? `Review of ${label} (${params.tip.slice(0, 8)})`,
    folderPath: path
  })
  return {
    ref,
    inbox: null,
    reviewWorkspaceId: workspace.folderWorkspace.id,
    reviewPath: path,
    repo
  }
}

async function applyFiles(
  runtime: HostRuntime,
  params: { dispatch: string | null; seq: number; files: string[] },
  file: string,
  dir: string,
  label: string
): Promise<HostApplied> {
  const base = params.dispatch
    ? await realpath(await dispatchWorktreePath(runtime, params.dispatch))
    : transferRoot(userDataPath())
  const inbox = await landInInbox({
    base,
    inWorktree: params.dispatch !== null,
    label,
    seq: params.seq,
    archive: file,
    dir,
    files: params.files
  })
  return { ref: null, inbox, reviewWorkspaceId: null, reviewPath: null, repo: null }
}

function mailWorker(
  runtime: HostRuntime,
  dispatchId: string,
  mail: { subject: string; body: string }
): void {
  const db = runtime.parts.orchestration.getOrchestrationDb()
  const taskId = db.dispatches.getDispatchContextById(dispatchId)?.task_id
  const runId = taskId ? db.tasks.getTask(taskId)?.run_id : undefined
  const to = `dispatch:${dispatchId}`
  db.messages.insertMessage({
    from: TRANSFER_MAIL_SENDER,
    to,
    type: 'handoff',
    subject: mail.subject,
    body: mail.body,
    ...(runId ? { runId } : {})
  })
  runtime.parts.mail.notifyMessageArrived(to, 'handoff')
}
