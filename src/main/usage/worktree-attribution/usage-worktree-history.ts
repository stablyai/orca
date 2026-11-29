import { readFile } from 'node:fs/promises'
import { z } from 'zod'
import { lazyZodSchema } from '../../../shared/schema/lazy-zod-schema'
import type { Repo } from '../../../shared/repository/repo-types'
import type { WorktreeMeta } from '../../../shared/worktree/meta-types'
import { UsageCacheSnapshotWriter } from '../cache/usage-cache-snapshot-writer'
import type { UsageWorktreeSource } from './usage-worktree-metadata'

type HistoryStore = Pick<UsageWorktreeSource, 'getRepos' | 'getAllWorktreeMeta'> & {
  onWorktreeMetaWritten: (listener: (write: { worktreeId: string }) => void) => () => void
}

const PERSIST_DEBOUNCE_MS = 250

const historyFileSchema = lazyZodSchema(() =>
  z.object({
    schemaVersion: z.literal(1),
    worktrees: z.array(z.tuple([z.string(), z.string()]))
  })
)

/** Remembers every worktree Orca has had, so removing one keeps its sessions in the Orca usage scope. */
export class UsageWorktreeHistory implements UsageWorktreeSource {
  private readonly displayNames = new Map<string, string>()
  private readonly writer: UsageCacheSnapshotWriter
  private readonly loaded: Promise<void>
  private readonly unsubscribe: () => void
  private persistTimer: ReturnType<typeof setTimeout> | null = null
  private dirty = false
  private disposed = false
  private writable = true
  private lastScheduledSerialized: string | null = null

  constructor(
    private readonly store: HistoryStore,
    file: string
  ) {
    this.writer = new UsageCacheSnapshotWriter('[usage-worktree-history]', () => file)
    const allMeta = store.getAllWorktreeMeta()
    for (const worktreeId in allMeta) {
      if (Object.hasOwn(allMeta, worktreeId)) {
        this.remember(worktreeId, allMeta[worktreeId].displayName)
      }
    }
    // Record on every metadata write: worktrees are often created and deleted between usage scans.
    // Read the live row, not the event: another host's write leaves the local row unchanged.
    this.unsubscribe = store.onWorktreeMetaWritten(({ worktreeId }) => {
      if (this.disposed) {
        return
      }
      const live = store.getAllWorktreeMeta()[worktreeId]
      if (live && this.remember(worktreeId, live.displayName)) {
        this.schedulePersist()
      }
    })
    this.loaded = readHistoryFile(file).then((saved) => {
      if (!saved) {
        this.writable = false
        return
      }
      for (const [worktreeId, displayName] of saved.entries) {
        // Names recorded since startup are newer than the file's.
        if (!this.displayNames.has(worktreeId)) {
          this.displayNames.set(worktreeId, displayName)
        }
      }
      let needsWrite = false
      for (const [worktreeId, name] of this.displayNames) {
        if (saved.entries.get(worktreeId) !== name) {
          needsWrite = true
          break
        }
      }
      if (needsWrite) {
        this.writeNow()
      } else if (saved.existed) {
        this.lastScheduledSerialized = this.serialize()
      }
    })
  }

  getRepos(): Repo[] {
    return this.store.getRepos()
  }

  getAllWorktreeMeta(): Record<string, Pick<WorktreeMeta, 'displayName'>> {
    return this.store.getAllWorktreeMeta()
  }

  getRememberedWorktreeDisplayNames(): ReadonlyMap<string, string> {
    return this.displayNames
  }

  whenLoaded(): Promise<void> {
    return this.loaded
  }

  async flush(): Promise<void> {
    this.clearPersistTimer()
    await this.loaded
    while (this.dirty) {
      this.dirty = false
      this.writeNow()
      await this.writer.flush()
    }
    await this.writer.flush()
  }

  dispose(): void {
    this.disposed = true
    this.clearPersistTimer()
    this.unsubscribe()
  }

  private remember(worktreeId: string, displayName: string | undefined): boolean {
    const name = displayName ?? ''
    if (this.displayNames.get(worktreeId) === name) {
      return false
    }
    this.displayNames.set(worktreeId, name)
    return true
  }

  private schedulePersist(): void {
    this.dirty = true
    this.clearPersistTimer()
    const timer = setTimeout(() => {
      this.persistTimer = null
      this.persist()
    }, PERSIST_DEBOUNCE_MS)
    timer.unref?.()
    this.persistTimer = timer
  }

  private clearPersistTimer(): void {
    if (this.persistTimer !== null) {
      clearTimeout(this.persistTimer)
      this.persistTimer = null
    }
  }

  private persist(): void {
    // Wait for the saved file, or this write would drop the worktrees only it remembers.
    void this.loaded.then(() => {
      if (!this.dirty || this.disposed) {
        return
      }
      this.dirty = false
      this.writeNow()
    })
  }

  private serialize(): string {
    return JSON.stringify({ schemaVersion: 1, worktrees: [...this.displayNames] })
  }

  private writeNow(): void {
    if (!this.writable) {
      return
    }
    const serialized = this.serialize()
    if (serialized === this.lastScheduledSerialized) {
      return
    }
    this.lastScheduledSerialized = serialized
    void this.writer
      .write(() => serialized)
      .catch(() => {
        if (this.lastScheduledSerialized === serialized) {
          this.lastScheduledSerialized = null
        }
      })
  }
}

/** Null when the file exists but can't be read or is from a newer build, so it is never overwritten. */
async function readHistoryFile(
  file: string
): Promise<{ entries: Map<string, string>; existed: boolean } | null> {
  let text: string
  try {
    text = await readFile(file, 'utf8')
  } catch (error) {
    return error instanceof Error && 'code' in error && error.code === 'ENOENT'
      ? { entries: new Map(), existed: false }
      : null
  }
  let json: unknown
  try {
    json = JSON.parse(text)
  } catch {
    // Unparseable: start over so the history can heal.
    return { entries: new Map(), existed: false }
  }
  const parsed = historyFileSchema.safeParse(json)
  return parsed.success ? { entries: new Map(parsed.data.worktrees), existed: true } : null
}
