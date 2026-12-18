import { readFile } from 'node:fs/promises'
import type { Repo } from '../../../shared/repository/repo-types'
import type { WorktreeMeta } from '../../../shared/worktree/meta-types'
import type { UsageCacheSnapshotWriter } from '../cache/usage-cache-snapshot-writer'
import type {
  UsageFolderWorkspaceRef,
  UsageProjectGroupHostRef,
  UsageWorktreeSource
} from './usage-worktree-metadata'

type HistoryStore = Pick<
  UsageWorktreeSource,
  'getRepos' | 'getFolderWorkspaces' | 'getProjectGroups' | 'getAllWorktreeMeta'
> & {
  onWorktreeMetaWritten: (listener: (write: { worktreeId: string }) => void) => () => void
}

const PERSIST_DEBOUNCE_MS = 250

/** Remembers every worktree Topo has had, so removing one keeps its sessions in the Topo usage scope. */
export class UsageWorktreeHistory implements UsageWorktreeSource {
  private readonly displayNames = new Map<string, string>()
  private writerLoad: Promise<UsageCacheSnapshotWriter> | null = null
  private readonly loaded: Promise<void>
  private readonly unsubscribe: () => void
  private persistTimer: ReturnType<typeof setTimeout> | null = null
  private dirty = false
  private disposed = false
  private writable = true

  constructor(
    private readonly store: HistoryStore,
    private readonly file: string
  ) {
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
      for (const [worktreeId, displayName] of saved) {
        // Names recorded since startup are newer than the file's.
        if (!this.displayNames.has(worktreeId)) {
          this.displayNames.set(worktreeId, displayName)
        }
      }
      for (const [worktreeId, name] of this.displayNames) {
        if (saved.get(worktreeId) !== name) {
          this.writeNow()
          break
        }
      }
    })
  }

  getRepos(): Repo[] {
    return this.store.getRepos()
  }

  getFolderWorkspaces(): UsageFolderWorkspaceRef[] {
    return this.store.getFolderWorkspaces?.() ?? []
  }

  getProjectGroups(): UsageProjectGroupHostRef[] {
    return this.store.getProjectGroups?.() ?? []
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
      await this.flushWriter()
    }
    await this.flushWriter()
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
    // A fixed deadline from the first unsaved change, so steady churn cannot postpone the save.
    if (this.persistTimer !== null) {
      return
    }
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

  private writeNow(): void {
    if (!this.writable) {
      return
    }
    // Serialized when the write runs, so writes queued behind a slow disk hold no snapshot.
    void this.writer()
      .then((writer) =>
        writer.write(() => JSON.stringify({ schemaVersion: 1, worktrees: [...this.displayNames] }))
      )
      .catch(() => {})
  }

  // Lazy: the writer lives in the usage service's chunk, which idle startup never otherwise loads.
  private writer(): Promise<UsageCacheSnapshotWriter> {
    return (this.writerLoad ??= import('../cache/usage-cache-snapshot-writer').then(
      ({ UsageCacheSnapshotWriter }) =>
        new UsageCacheSnapshotWriter('[usage-worktree-history]', () => this.file)
    ))
  }

  /** Never rejects; queued failures are already logged. */
  private flushWriter(): Promise<void> {
    return (
      this.writerLoad?.then(
        (writer) => writer.flush(),
        () => {}
      ) ?? Promise.resolve()
    )
  }
}

/** Null when the file exists but can't be read or is from a newer build, so it is never overwritten. */
async function readHistoryFile(file: string): Promise<Map<string, string> | null> {
  let text: string
  try {
    text = await readFile(file, 'utf8')
  } catch (error) {
    return error instanceof Error && 'code' in error && error.code === 'ENOENT' ? new Map() : null
  }
  let json: unknown
  try {
    json = JSON.parse(text)
  } catch {
    // Unparseable: start over so the history can heal.
    return new Map()
  }
  if (
    !json ||
    typeof json !== 'object' ||
    !('schemaVersion' in json) ||
    json.schemaVersion !== 1 ||
    !('worktrees' in json) ||
    !Array.isArray(json.worktrees)
  ) {
    return null
  }
  // Validate while indexing so startup never clones the entire history.
  const names = new Map<string, string>()
  for (const entry of json.worktrees) {
    if (
      !Array.isArray(entry) ||
      entry.length !== 2 ||
      typeof entry[0] !== 'string' ||
      typeof entry[1] !== 'string'
    ) {
      return null
    }
    names.set(entry[0], entry[1])
  }
  return names
}
