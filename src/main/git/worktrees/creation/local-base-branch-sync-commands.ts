import { resolve } from 'node:path'
import {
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
  commonDir: string
  callerId: string
  request: LocalBaseBranchSyncRequest
  result?: LocalBaseBranchSyncResult
  running?: Promise<LocalBaseBranchSyncResult>
  undoUsed: boolean
  createdAt: number
}

// Why bounded and in memory: a receipt only serves one-click Undo and a lost-reply lookup; after a restart the backup branch itself is the recovery.
const RECEIPT_LIFETIME_MS = 60 * 60 * 1000
const MAX_RECEIPTS = 32
const receipts = new Map<string, Receipt>()

function pruneReceipts(now: number): void {
  for (const [id, receipt] of receipts) {
    if (now - receipt.createdAt > RECEIPT_LIFETIME_MS && !receipt.running) {
      receipts.delete(id)
    }
  }
  // Oldest first: Map keeps insertion order.
  for (const [id, receipt] of receipts) {
    if (receipts.size <= MAX_RECEIPTS) {
      break
    }
    if (!receipt.running) {
      receipts.delete(id)
    }
  }
}

async function commonDirOf(git: LocalBaseBranchGit, repoPath: string): Promise<string> {
  const { stdout } = await git.exec(['rev-parse', '--git-common-dir'], repoPath)
  return resolve(repoPath, stdout.replace(/\r?\n$/, ''))
}

/** The receipt for this operation only when the same caller asks about the same repository. */
async function ownedReceipt(
  git: LocalBaseBranchGit,
  scope: LocalBaseBranchSyncScope
): Promise<Receipt | undefined> {
  const receipt = receipts.get(scope.operationId)
  if (!receipt || receipt.callerId !== scope.callerId) {
    return undefined
  }
  // The repo identity is only known once the run has read it.
  await receipt.running
  return receipt.commonDir === (await commonDirOf(git, scope.repoPath)) ? receipt : undefined
}

/** The "main not updated" card's Sync, on the host that ran the refresh. Repeating an operation id returns its first answer. */
export async function syncLocalBaseBranch(
  scope: LocalBaseBranchSyncScope,
  request: LocalBaseBranchSyncRequest,
  options: GitWorktreeExecOptions = {}
): Promise<LocalBaseBranchSyncResult> {
  const git = localBaseBranchGit(options)
  const known = receipts.get(scope.operationId)
  if (known) {
    const owned = await ownedReceipt(git, scope).catch(() => undefined)
    return owned?.result ?? { status: 'failed', reason: 'not_eligible' }
  }
  const now = Date.now()
  pruneReceipts(now)
  // Registered before any await, so a repeated id joins this run instead of starting a second write.
  const receipt: Receipt = {
    commonDir: '',
    callerId: scope.callerId,
    request,
    undoUsed: false,
    createdAt: now
  }
  receipts.set(scope.operationId, receipt)
  const running = (async (): Promise<LocalBaseBranchSyncResult> => {
    try {
      receipt.commonDir = await commonDirOf(git, scope.repoPath)
    } catch {
      receipt.result = { status: 'failed', reason: 'error' }
      return receipt.result
    }
    receipt.result = await runWithGitReadCacheInvalidation(() =>
      syncLocalBaseBranchToRemote(git, scope.repoPath, request)
    )
    receipt.running = undefined
    return receipt.result
  })()
  receipt.running = running
  return running
}

/** Where an operation stands, for a client whose reply was lost. */
export async function readLocalBaseBranchSyncStatus(
  scope: LocalBaseBranchSyncScope,
  options: GitWorktreeExecOptions = {}
): Promise<LocalBaseBranchSyncStatus> {
  const receipt = await ownedReceipt(localBaseBranchGit(options), scope).catch(() => undefined)
  if (!receipt) {
    return { status: 'unknown' }
  }
  return receipt.result ?? { status: 'running' }
}

/** Undo for one synced operation, once. The backup branch is always kept. */
export async function undoLocalBaseBranchSyncOnHost(
  scope: LocalBaseBranchSyncScope,
  options: GitWorktreeExecOptions = {}
): Promise<LocalBaseBranchUndoResult> {
  const git = localBaseBranchGit(options)
  const receipt = await ownedReceipt(git, scope).catch(() => undefined)
  const result = receipt?.result
  if (!receipt || receipt.undoUsed || result?.status !== 'synced') {
    return { status: 'failed', reason: 'not_eligible' }
  }
  receipt.undoUsed = true
  return runWithGitReadCacheInvalidation(() =>
    undoLocalBaseBranchSync(git, scope.repoPath, {
      ...receipt.request,
      backupBranch: result.backupBranch
    })
  )
}
