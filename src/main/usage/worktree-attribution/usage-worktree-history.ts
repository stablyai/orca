import { readFile } from 'node:fs/promises'
import { isRepoOnCatalogHost, LOCAL_EXECUTION_HOST_ID } from '#shared/execution-host/execution-host'
import {
  createRepoRowExecutionHostLookup,
  type RepoRowExecutionHostLookup
} from '#shared/execution-host/worktree-execution-host-resolution'
import type { Repo } from '#shared/repository/repo-types'
import { getRepoIdFromWorktreeId } from '#shared/worktree/id'
import type { UsageCacheSnapshotWriter } from '../cache/usage-cache-snapshot-writer'
import type {
  UsageFolderWorkspaceRef,
  UsageProjectGroupHostRef,
  UsageWorktreeMeta,
  UsageWorktreeSource
} from './usage-worktree-metadata'

type HistoryStore = Pick<
  UsageWorktreeSource,
  'getRepos' | 'getFolderWorkspaces' | 'getProjectGroups' | 'getAllWorktreeMeta'
> & {
  onWorktreeMetaWritten: (listener: (write: { worktreeId: string }) => void) => () => void
}

const PERSIST_DEBOUNCE_MS = 250

/** Remembers every worktree Orca has had, so removing one keeps its sessions in the Orca usage scope. */
export class UsageWorktreeHistory implements UsageWorktreeSource {
  private readonly displayNames = new Map<string, string>()
  private readonly taskFolderRoots = new Map<string, string>()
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
    let owners: RepoRowExecutionHostLookup<Repo> | undefined
    const initialOwners = () => (owners ??= createRepoRowExecutionHostLookup(store.getRepos()))
    for (const worktreeId in allMeta) {
      if (Object.hasOwn(allMeta, worktreeId)) {
        this.remember(worktreeId, allMeta[worktreeId], initialOwners)
      }
    }
    // Record on every metadata write: worktrees are often created and deleted between usage scans.
    // Read the live row, not the event: another host's write leaves the local row unchanged.
    this.unsubscribe = store.onWorktreeMetaWritten(({ worktreeId }) => {
      if (this.disposed) {
        return
      }
      const live = store.getAllWorktreeMeta()[worktreeId]
      if (live && this.remember(worktreeId, live)) {
        this.schedulePersist()
      }
    })
    this.loaded = readHistoryFile(file).then((saved) => {
      if (!saved) {
        this.writable = false
        return
      }
      for (const [worktreeId, displayName] of saved.names) {
        // A row seen since startup takes precedence, including removal of a previous root.
        if (!this.displayNames.has(worktreeId)) {
          this.displayNames.set(worktreeId, displayName)
          const root = saved.roots.get(worktreeId)
          if (root) {
            this.taskFolderRoots.set(worktreeId, root)
          }
        }
      }
      for (const [worktreeId, name] of this.displayNames) {
        if (
          saved.names.get(worktreeId) !== name ||
          saved.roots.get(worktreeId) !== this.taskFolderRoots.get(worktreeId)
        ) {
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

  getAllWorktreeMeta(): Record<string, UsageWorktreeMeta> {
    return this.store.getAllWorktreeMeta()
  }

  getRememberedWorktreeDisplayNames(): ReadonlyMap<string, string> {
    return this.displayNames
  }

  getRememberedTaskFolderRoots(): ReadonlyMap<string, string> {
    return this.taskFolderRoots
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

  private remember(
    worktreeId: string,
    meta: UsageWorktreeMeta,
    initialOwners?: () => RepoRowExecutionHostLookup<Repo>
  ): boolean {
    const name = meta.displayName ?? ''
    const local = !meta.hostId || meta.hostId === LOCAL_EXECUTION_HOST_ID
    let root = local ? meta.taskFolderRoot?.trim() || undefined : undefined
    if (root && !meta.hostId) {
      // Unstamped roots are local only when a single local project owns the id at capture time.
      const owners = initialOwners?.() ?? createRepoRowExecutionHostLookup(this.store.getRepos())
      const rows = owners.rowsFor(getRepoIdFromWorktreeId(worktreeId))
      if (rows.length !== 1 || !isRepoOnCatalogHost(rows[0])) {
        root = undefined
      }
    }
    if (
      this.displayNames.get(worktreeId) === name &&
      this.taskFolderRoots.get(worktreeId) === root
    ) {
      return false
    }
    this.displayNames.set(worktreeId, name)
    if (root) {
      this.taskFolderRoots.set(worktreeId, root)
    } else {
      this.taskFolderRoots.delete(worktreeId)
    }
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
        writer.write(() =>
          JSON.stringify({
            schemaVersion: 1,
            worktrees: [...this.displayNames],
            taskFolderRoots: this.taskFolderRoots.size ? [...this.taskFolderRoots] : undefined
          })
        )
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

type SavedHistory = { names: Map<string, string>; roots: Map<string, string> }

/** Null when the file exists but can't be read or is from a newer build, so it is never overwritten. */
async function readHistoryFile(file: string): Promise<SavedHistory | null> {
  let text: string
  try {
    text = await readFile(file, 'utf8')
  } catch (error) {
    return error instanceof Error && 'code' in error && error.code === 'ENOENT'
      ? { names: new Map(), roots: new Map() }
      : null
  }
  let json: unknown
  try {
    json = JSON.parse(text)
  } catch {
    // Unparseable: start over so the history can heal.
    return { names: new Map(), roots: new Map() }
  }
  if (
    !json ||
    typeof json !== 'object' ||
    !('schemaVersion' in json) ||
    json.schemaVersion !== 1 ||
    !('worktrees' in json)
  ) {
    return null
  }
  const names = readPairs(json.worktrees)
  const roots =
    'taskFolderRoots' in json ? readPairs(json.taskFolderRoots) : new Map<string, string>()
  return names && roots ? { names, roots } : null
}

// Validate while indexing so startup never clones the entire history.
function readPairs(entries: unknown): Map<string, string> | null {
  if (!Array.isArray(entries)) {
    return null
  }
  const pairs = new Map<string, string>()
  for (const entry of entries) {
    if (
      !Array.isArray(entry) ||
      entry.length !== 2 ||
      typeof entry[0] !== 'string' ||
      typeof entry[1] !== 'string'
    ) {
      return null
    }
    pairs.set(entry[0], entry[1])
  }
  return pairs
}
