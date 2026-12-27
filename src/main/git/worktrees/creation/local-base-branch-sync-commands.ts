import { normalizeRuntimePathForLocalPlatform } from '../../../../shared/file-access/cross-platform-path'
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
import { gitCommonDirPath, localBaseBranchGit } from './worktree-base-refresh'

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
  /** Resolves with the Sync's own result; a repeated id waits on it. */
  settled: Promise<LocalBaseBranchSyncResult>
  running: boolean
  undo: 'unused' | 'running' | 'consumed'
  /** One reconciliation of an uncertain result at a time. */
  reconciling?: Promise<void>
  createdAt: number
}

// Why bounded and in memory: a receipt only serves one-click Undo and a lost-reply lookup; after a restart the backup branch itself is the recovery.
const RECEIPT_LIFETIME_MS = 60 * 60 * 1000
const MAX_RECEIPTS = 32
const receipts = new Map<string, Receipt>()

/** A receipt whose Sync or Undo is still running is never expired, evicted or counted as free. */
function isActive(receipt: Receipt): boolean {
  return receipt.running || receipt.undo === 'running' || receipt.reconciling !== undefined
}

function isExpired(receipt: Receipt, now: number): boolean {
  return !isActive(receipt) && now - receipt.createdAt > RECEIPT_LIFETIME_MS
}

/** Drops expired receipts, then the oldest settled ones without a usable Undo, then the oldest settled ones. */
function pruneReceipts(now: number): void {
  for (const [id, receipt] of receipts) {
    if (isExpired(receipt, now)) {
      receipts.delete(id)
    }
  }
  const settled = [...receipts].filter(([, receipt]) => !isActive(receipt))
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

/** The repository's identity: a linked checkout prints an absolute (under WSL, Linux) path, the main one a relative one.
 *  Byte-exact on Linux, where names that differ only in Unicode form are different repositories. */
export async function localBaseBranchCommonDir(
  git: Pick<LocalBaseBranchGit, 'exec'>,
  repoPath: string,
  options: Pick<GitWorktreeExecOptions, 'wslDistro'>,
  platform: NodeJS.Platform = process.platform
): Promise<string> {
  const { stdout } = await git.exec(['rev-parse', '--git-common-dir'], repoPath)
  return normalizeRuntimePathForLocalPlatform(
    gitCommonDirPath(stdout.replace(/\r?\n$/, ''), repoPath, options),
    platform
  )
}

/** The receipt for this operation only when the same caller asks about the same repository, before it expires. */
async function ownedReceipt(
  git: LocalBaseBranchGit,
  scope: LocalBaseBranchSyncScope,
  options: GitWorktreeExecOptions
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
  const sameRepo =
    commonDir !== undefined &&
    commonDir === (await localBaseBranchCommonDir(git, scope.repoPath, options))
  // The receipt may have expired or been replaced while the repository was read.
  return sameRepo && receipts.get(scope.operationId) === receipt && !isExpired(receipt, Date.now())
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
    const owned = await ownedReceipt(git, scope, options).catch(() => undefined)
    if (!owned) {
      return { status: 'failed', reason: 'not_eligible' }
    }
    // A repeated id joins its operation and never writes again; it gets the result as reconciled since.
    const settled = await owned.settled
    return owned.result ?? settled
  }
  const now = Date.now()
  pruneReceipts(now)
  if (receipts.size >= MAX_RECEIPTS) {
    // Every slot holds a running operation; refuse rather than forget one.
    return { status: 'failed', reason: 'busy' }
  }
  // Registered before any await, so a repeated id joins this operation instead of starting a second write.
  const commonDir = localBaseBranchCommonDir(git, scope.repoPath, options).catch(() => undefined)
  let settle: (result: LocalBaseBranchSyncResult) => void = () => {}
  const receipt: Receipt = {
    commonDir,
    callerId: scope.callerId,
    request,
    settled: new Promise((resolve) => {
      settle = resolve
    }),
    running: true,
    undo: 'unused',
    createdAt: now
  }
  receipts.set(scope.operationId, receipt)
  let result: LocalBaseBranchSyncResult = { status: 'failed', reason: 'error' }
  try {
    if ((await commonDir) !== undefined) {
      let finished: LocalBaseBranchSyncResult | undefined
      try {
        result = await runWithGitReadCacheInvalidation(async () => {
          finished = await syncLocalBaseBranchToRemote(git, scope.repoPath, request)
          return finished
        })
      } catch {
        // Git's own answer survives a throw after it; without one, a write may have started.
        result = finished ?? { status: 'uncertain' }
      }
    }
    return result
  } finally {
    receipt.result = result
    receipt.running = false
    settle(result)
  }
}

/** Where an operation stands, for a client whose reply was lost: running, its result, or unknown. */
export async function readLocalBaseBranchSyncStatus(
  scope: LocalBaseBranchSyncScope,
  options: GitWorktreeExecOptions = {}
): Promise<LocalBaseBranchSyncStatus> {
  const git = localBaseBranchGit(options)
  const receipt = await ownedReceipt(git, scope, options).catch(() => undefined)
  if (!receipt) {
    return { status: 'unknown' }
  }
  if (!receipt.result) {
    return { status: 'running' }
  }
  // A write whose answer was lost may have finished since; the refs say whether it committed.
  receipt.reconciling ??= reconcile(git, scope.repoPath, receipt).finally(() => {
    receipt.reconciling = undefined
  })
  await receipt.reconciling
  return receipt.result
}

/** Upgrades an uncertain result to synced once the refs show the write committed; never downgrades. */
async function reconcile(
  git: LocalBaseBranchGit,
  repoPath: string,
  receipt: Receipt
): Promise<void> {
  const current = receipt.result
  if (current?.status !== 'uncertain' || !current.backupBranch) {
    return
  }
  const backupBranch = current.backupBranch
  const next = await runWithGitReadCacheInvalidation(() =>
    reconcileUncertainSync(git, repoPath, receipt.request, backupBranch)
  )
  if (next.status === 'synced' && receipt.result?.status === 'uncertain') {
    receipt.result = next
  }
}

/** Undo for one synced operation. A proven refusal leaves Undo usable; a restore or an unknown outcome uses it up. The backup branch is always kept. */
export async function undoLocalBaseBranchSyncOnHost(
  scope: LocalBaseBranchSyncScope,
  options: GitWorktreeExecOptions = {}
): Promise<LocalBaseBranchUndoResult> {
  const git = localBaseBranchGit(options)
  const receipt = await ownedReceipt(git, scope, options).catch(() => undefined)
  const result = receipt?.result
  // Recheck with no await in between: the receipt may have expired or been replaced while ownership was read.
  if (
    !receipt ||
    receipts.get(scope.operationId) !== receipt ||
    receipt.undo !== 'unused' ||
    result?.status !== 'synced'
  ) {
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
