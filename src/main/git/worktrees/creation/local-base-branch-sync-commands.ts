import { resolve } from 'node:path'
import {
  reconcileUncertainSync,
  syncLocalBaseBranchToRemote,
  undoLocalBaseBranchSync,
  type LocalBaseBranchSyncRequest,
  type LocalBaseBranchSyncResult,
  type LocalBaseBranchUndoResult
} from '../../../../shared/worktree/base-refs/local-base-branch-sync'
import type { LocalBaseBranchGit } from '../../../../shared/worktree/base-refs/local-base-branch-fast-forward'
import { runWithGitReadCacheInvalidation } from '../../source-control/git-read-cache-invalidation'
import type { GitWorktreeExecOptions } from '../worktree-operation-options'
import { localBaseBranchGit } from './worktree-base-refresh'

/** Who asked and where: an operation is only ever continued by the same caller on the same repository. */
export type LocalBaseBranchSyncScope = {
  repoPath: string
  operationId: string
  callerId: string
}

export type LocalBaseBranchSyncStatus =
  | LocalBaseBranchSyncResult
  | { status: 'running' | 'unknown' }

type Receipt = {
  /** The repository this operation ran in, once read; status and Undo wait only for this, not for the write. */
  commonDir: Promise<string | undefined>
  callerId: string
  request: LocalBaseBranchSyncRequest
  result?: LocalBaseBranchSyncResult
  running: boolean
  undo: 'unused' | 'running' | 'consumed'
  createdAt: number
}

// Why bounded and in memory: a receipt only serves one-click Undo and a lost-reply lookup; after a restart the backup branch itself is the recovery.
const RECEIPT_LIFETIME_MS = 60 * 60 * 1000
const MAX_RECEIPTS = 32
const receipts = new Map<string, Receipt>()

function isExpired(receipt: Receipt, now: number): boolean {
  return !receipt.running && now - receipt.createdAt > RECEIPT_LIFETIME_MS
}

/** Drops expired receipts, then the oldest settled ones without a usable Undo, then the oldest settled ones. */
function pruneReceipts(now: number): void {
  for (const [id, receipt] of receipts) {
    if (isExpired(receipt, now)) {
      receipts.delete(id)
    }
  }
  const settled = [...receipts].filter(([, receipt]) => !receipt.running)
  const undoable = (receipt: Receipt) =>
    receipt.result?.status === 'synced' && receipt.undo === 'unused'
  for (const [id] of [
    ...settled.filter(([, receipt]) => !undoable(receipt)),
    ...settled.filter(([, receipt]) => undoable(receipt))
  ]) {
    if (receipts.size < MAX_RECEIPTS) {
      break
    }
    receipts.delete(id)
  }
}

async function commonDirOf(git: LocalBaseBranchGit, repoPath: string): Promise<string> {
  const { stdout } = await git.exec(['rev-parse', '--git-common-dir'], repoPath)
  return resolve(repoPath, stdout.replace(/\r?\n$/, ''))
}

/** The receipt for this operation only when the same caller asks about the same repository, before it expires. */
async function ownedReceipt(
  git: LocalBaseBranchGit,
  scope: LocalBaseBranchSyncScope
): Promise<Receipt | undefined> {
  const receipt = receipts.get(scope.operationId)
  if (!receipt || receipt.callerId !== scope.callerId) {
    return undefined
  }
  if (isExpired(receipt, Date.now())) {
    receipts.delete(scope.operationId)
    return undefined
  }
  const commonDir = await receipt.commonDir
  return commonDir !== undefined && commonDir === (await commonDirOf(git, scope.repoPath))
    ? receipt
    : undefined
}

/** The "main not updated" card's Sync, on the host that ran the refresh. Repeating an operation id never writes twice. */
export async function syncLocalBaseBranch(
  scope: LocalBaseBranchSyncScope,
  request: LocalBaseBranchSyncRequest,
  options: GitWorktreeExecOptions = {}
): Promise<LocalBaseBranchSyncResult> {
  const git = localBaseBranchGit(options)
  if (receipts.has(scope.operationId)) {
    const owned = await ownedReceipt(git, scope).catch(() => undefined)
    return owned?.result ?? { status: 'failed', reason: 'not_eligible' }
  }
  const now = Date.now()
  pruneReceipts(now)
  if (receipts.size >= MAX_RECEIPTS) {
    // Every slot holds a running write; refuse rather than forget one.
    return { status: 'failed', reason: 'error' }
  }
  // Registered before any await, so a repeated id joins this operation instead of starting a second write.
  const commonDir = commonDirOf(git, scope.repoPath).catch(() => undefined)
  const receipt: Receipt = {
    commonDir,
    callerId: scope.callerId,
    request,
    running: true,
    undo: 'unused',
    createdAt: now
  }
  receipts.set(scope.operationId, receipt)
  try {
    receipt.result =
      (await commonDir) === undefined
        ? { status: 'failed', reason: 'error' }
        : await runWithGitReadCacheInvalidation(() =>
            syncLocalBaseBranchToRemote(git, scope.repoPath, request)
          )
    return receipt.result
  } finally {
    receipt.running = false
  }
}

/** Where an operation stands, for a client whose reply was lost: running, its result, or unknown. */
export async function readLocalBaseBranchSyncStatus(
  scope: LocalBaseBranchSyncScope,
  options: GitWorktreeExecOptions = {}
): Promise<LocalBaseBranchSyncStatus> {
  const git = localBaseBranchGit(options)
  const receipt = await ownedReceipt(git, scope).catch(() => undefined)
  if (!receipt) {
    return { status: 'unknown' }
  }
  const result = receipt.result
  if (!result) {
    return { status: 'running' }
  }
  // A write whose answer was lost may have finished since; the refs say whether it committed.
  if (result.status === 'uncertain' && result.backupBranch) {
    const backupBranch = result.backupBranch
    receipt.result = await runWithGitReadCacheInvalidation(() =>
      reconcileUncertainSync(git, scope.repoPath, receipt.request, backupBranch)
    )
  }
  return receipt.result ?? result
}

/** Undo for one synced operation. A proven refusal leaves Undo usable; a restore or an unknown outcome uses it up. The backup branch is always kept. */
export async function undoLocalBaseBranchSyncOnHost(
  scope: LocalBaseBranchSyncScope,
  options: GitWorktreeExecOptions = {}
): Promise<LocalBaseBranchUndoResult> {
  const git = localBaseBranchGit(options)
  const receipt = await ownedReceipt(git, scope).catch(() => undefined)
  const result = receipt?.result
  if (!receipt || receipt.undo !== 'unused' || result?.status !== 'synced') {
    return { status: 'failed', reason: 'not_eligible' }
  }
  receipt.undo = 'running'
  let undone: LocalBaseBranchUndoResult = { status: 'uncertain', backupBranch: result.backupBranch }
  try {
    undone = await runWithGitReadCacheInvalidation(() =>
      undoLocalBaseBranchSync(git, scope.repoPath, {
        ...receipt.request,
        backupBranch: result.backupBranch
      })
    )
    return undone
  } finally {
    receipt.undo = undone.status === 'failed' ? 'unused' : 'consumed'
  }
}
