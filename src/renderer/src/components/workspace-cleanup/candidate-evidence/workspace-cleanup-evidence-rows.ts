import { WORKSPACE_CLEANUP_TARGET_BATCH_LIMIT } from '#shared/workspace-cleanup/workspace-cleanup'
import type { QueuedWorkspaceCleanupGitEvidenceTarget } from '@/store/slices/workspace-cleanup/workspace-cleanup-git-evidence'

/** Which rows wait for a Git check, which are being checked, and how many were asked for. */
export class WorkspaceCleanupEvidenceRows {
  private queue: QueuedWorkspaceCleanupGitEvidenceTarget[] = []
  private readonly queuedWorktreeIds = new Set<string>()
  private readonly queuedIdentities = new Set<string>()
  private readonly inFlightWorktreeIds = new Set<string>()
  private readonly inFlightIdentities = new Set<string>()
  // Multi-host twins share a worktreeId, so it settles only after all hosts answer.
  private readonly unansweredByWorktreeId = new Map<string, Set<string>>()
  // Why: outlives clear(), so restarted filters share one physical RPC/subprocess cap.
  private readonly activeRequestWorktreeIds = new Set<string>()
  private total = 0

  get totalCount(): number {
    return this.total
  }

  get checkedCount(): number {
    return this.total - this.queuedWorktreeIds.size - this.inFlightWorktreeIds.size
  }

  get hasQueued(): boolean {
    return this.queue.length > 0
  }

  get isRequestActive(): boolean {
    return this.activeRequestWorktreeIds.size > 0
  }

  get isIdle(): boolean {
    return this.queuedWorktreeIds.size === 0 && this.inFlightWorktreeIds.size === 0
  }

  pendingWorktreeIds(): Set<string> {
    return new Set([...this.queuedWorktreeIds, ...this.inFlightWorktreeIds])
  }

  pendingIdentities(): string[] {
    return [...this.queuedIdentities, ...this.inFlightIdentities]
  }

  isRequested(worktreeId: string): boolean {
    return this.activeRequestWorktreeIds.has(worktreeId)
  }

  enqueue(targets: readonly QueuedWorkspaceCleanupGitEvidenceTarget[]): void {
    for (const entry of targets) {
      this.queue.push(entry)
      this.queuedWorktreeIds.add(entry.worktreeId)
      for (const identity of entry.identities) {
        this.queuedIdentities.add(identity)
      }
    }
    this.total += targets.length
  }

  startBatch(): QueuedWorkspaceCleanupGitEvidenceTarget[] {
    // Honor main's targeted-scan limit or overflow IDs are silently dropped but marked attempted.
    const batch = this.queue.slice(0, WORKSPACE_CLEANUP_TARGET_BATCH_LIMIT)
    this.queue = this.queue.slice(batch.length)
    for (const entry of batch) {
      this.queuedWorktreeIds.delete(entry.worktreeId)
      this.inFlightWorktreeIds.add(entry.worktreeId)
      this.activeRequestWorktreeIds.add(entry.worktreeId)
      this.unansweredByWorktreeId.set(entry.worktreeId, new Set(entry.identities))
      for (const identity of entry.identities) {
        this.queuedIdentities.delete(identity)
        this.inFlightIdentities.add(identity)
      }
    }
    return batch
  }

  markAnswered(worktreeId: string, identity: string): void {
    this.inFlightIdentities.delete(identity)
    const unanswered = this.unansweredByWorktreeId.get(worktreeId)
    if (!unanswered) {
      return
    }
    unanswered.delete(identity)
    if (unanswered.size === 0) {
      this.unansweredByWorktreeId.delete(worktreeId)
      this.inFlightWorktreeIds.delete(worktreeId)
    }
  }

  /** The request ended; rows of a cleared batch only release the request cap. */
  endRequest(batch: readonly QueuedWorkspaceCleanupGitEvidenceTarget[]): void {
    for (const entry of batch) {
      this.activeRequestWorktreeIds.delete(entry.worktreeId)
    }
  }

  /** Returns whether a row was still being checked. */
  endBatch(batch: readonly QueuedWorkspaceCleanupGitEvidenceTarget[]): boolean {
    let endedUnanswered = false
    for (const entry of batch) {
      this.unansweredByWorktreeId.delete(entry.worktreeId)
      endedUnanswered = this.inFlightWorktreeIds.delete(entry.worktreeId) || endedUnanswered
      for (const identity of entry.identities) {
        this.inFlightIdentities.delete(identity)
      }
    }
    return endedUnanswered
  }

  clear(): void {
    this.queue = []
    this.queuedWorktreeIds.clear()
    this.queuedIdentities.clear()
    this.inFlightWorktreeIds.clear()
    this.inFlightIdentities.clear()
    this.unansweredByWorktreeId.clear()
    this.total = 0
  }
}
