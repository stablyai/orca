import { localWorktreeIdentityKey } from '../../../shared/worktree/id'
import type { WorktreeRemovalRecord } from './worktree-removal-records'

const NO_REMOVALS: ReadonlyMap<string, WorktreeRemovalRecord> = new Map()

/** Repo snapshots change only with their reservations, never with unrelated metadata joins. */
export class WorktreeRemovalReservations extends Map<string, WorktreeRemovalRecord> {
  private readonly byRepo = new Map<string, Map<string, WorktreeRemovalRecord>>()
  private readonly byCheckout = new Map<string, Set<WorktreeRemovalRecord>>()
  private readonly snapshots = new Map<string, ReadonlyMap<string, WorktreeRemovalRecord>>()

  /** Saved tabs can use another Windows path spelling. Reservations and retries still use exact IDs. */
  ownsCheckout(id: string): boolean {
    if (!this.size) {
      return false
    }
    const records = this.byCheckout.get(localWorktreeIdentityKey(id, process.platform))
    return records ? Array.from(records).some((record) => !record.trashPath) : false
  }

  override set(id: string, record: WorktreeRemovalRecord): this {
    const previous = this.get(id)
    if (previous === record) {
      return this
    }
    if (previous) {
      this.removeRepoRecord(id, previous.repoId)
    }
    super.set(id, record)
    const key = localWorktreeIdentityKey(id, process.platform)
    const aliases = this.byCheckout.get(key) ?? new Set<WorktreeRemovalRecord>()
    if (previous) {
      aliases.delete(previous)
    }
    aliases.add(record)
    this.byCheckout.set(key, aliases)
    let records = this.byRepo.get(record.repoId)
    if (!records) {
      records = new Map()
      this.byRepo.set(record.repoId, records)
    }
    records.set(id, record)
    this.snapshots.delete(record.repoId)
    return this
  }

  override delete(id: string): boolean {
    const previous = this.get(id)
    if (!previous) {
      return false
    }
    this.removeRepoRecord(id, previous.repoId)
    const key = localWorktreeIdentityKey(id, process.platform)
    const aliases = this.byCheckout.get(key)
    aliases?.delete(previous)
    if (!aliases?.size) {
      this.byCheckout.delete(key)
    }
    return super.delete(id)
  }

  override clear(): void {
    super.clear()
    this.byRepo.clear()
    this.byCheckout.clear()
    this.snapshots.clear()
  }

  snapshotForRepo(repoId: string): ReadonlyMap<string, WorktreeRemovalRecord> {
    const records = this.byRepo.get(repoId)
    if (!records) {
      return NO_REMOVALS
    }
    let snapshot = this.snapshots.get(repoId)
    if (!snapshot) {
      snapshot = new Map(records)
      this.snapshots.set(repoId, snapshot)
    }
    return snapshot
  }

  private removeRepoRecord(id: string, repoId: string): void {
    const records = this.byRepo.get(repoId)
    records?.delete(id)
    if (records?.size === 0) {
      this.byRepo.delete(repoId)
    }
    this.snapshots.delete(repoId)
  }
}
