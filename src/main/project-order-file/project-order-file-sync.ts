import {
  MAX_CANONICAL_PROJECT_ORDER_ENTRIES,
  canonicalProjectOrdersEqual,
  mergeCanonicalProjectOrder,
  type ProjectOrderFileState,
  type RecordProjectOrderFileResult
} from '../../shared/project-order-file/canonical-project-order'
import { formatProjectOrderDocument } from '../../shared/project-order-file/project-order-file-document'
import { setActiveCanonicalProjectOrderProvider } from './active-canonical-project-order'
import {
  getProjectOrderFilePath,
  readProjectOrderFile,
  writeProjectOrderFileAtomic
} from './project-order-file-io'
import { ProjectOrderFileWatcher } from './project-order-file-watcher'

export type ProjectOrderFileSyncOptions = {
  homePath: string
  onOrderChanged?: (state: ProjectOrderFileState) => void
  onCanonicalOrderChanged?: (state: ProjectOrderFileState) => void
  debounceMs?: number
  registerAsActiveProvider?: boolean
}

const DEFAULT_WATCH_DEBOUNCE_MS = 150
const MAX_CONFLICT_RETRIES = 2

export class ProjectOrderFileSync {
  private readonly filePath: string
  private readonly listeners = new Set<(state: ProjectOrderFileState) => void>()
  private readonly onCanonicalOrderChanged?: (state: ProjectOrderFileState) => void
  private readonly watcher: ProjectOrderFileWatcher
  private readonly unregisterActiveProvider: (() => void) | null

  private state: ProjectOrderFileState = {
    status: 'missing',
    exists: false,
    projects: [],
    revision: 0
  }
  private initialized = false
  private disposed = false
  private lastWrittenContent: string | null = null
  private queue: Promise<void> = Promise.resolve()

  constructor(options: ProjectOrderFileSyncOptions) {
    this.filePath = getProjectOrderFilePath(options.homePath)
    this.onCanonicalOrderChanged = options.onCanonicalOrderChanged
    if (options.onOrderChanged) {
      this.listeners.add(options.onOrderChanged)
    }
    this.unregisterActiveProvider =
      options.registerAsActiveProvider !== false
        ? setActiveCanonicalProjectOrderProvider(() => this.state.projects)
        : null
    this.watcher = new ProjectOrderFileWatcher(
      this.filePath,
      options.debounceMs ?? DEFAULT_WATCH_DEBOUNCE_MS,
      () => {
        void this.enqueue(async () => {
          if (this.disposed) {
            return
          }
          await this.refreshFromDiskInternal({ notifyListeners: true })
          await this.watcher.ensure()
        })
      }
    )
  }

  getFilePath(): string {
    return this.filePath
  }

  getCanonicalOrder(): readonly string[] {
    return this.state.projects
  }

  subscribe(listener: (state: ProjectOrderFileState) => void): () => void {
    this.listeners.add(listener)
    return () => {
      this.listeners.delete(listener)
    }
  }

  async start(): Promise<void> {
    await this.enqueue(async () => {
      if (this.disposed) {
        return
      }
      await this.refreshFromDiskInternal({ notifyListeners: false })
      this.initialized = true
      await this.watcher.ensure()
    })
  }

  async getState(): Promise<ProjectOrderFileState> {
    await this.enqueue(async () => {
      if (this.disposed) {
        return
      }
      if (!this.initialized || this.watcher.activeCount === 0) {
        await this.refreshFromDiskInternal({ notifyListeners: false })
        this.initialized = true
        await this.watcher.ensure()
      }
    })
    return this.snapshotState()
  }

  async recordOrder(
    visibleCanonicalKeys: readonly string[],
    options?: { isWriteHeld?: () => boolean }
  ): Promise<RecordProjectOrderFileResult> {
    let result: RecordProjectOrderFileResult = { ...this.snapshotState(), written: false }
    await this.enqueue(async () => {
      if (this.disposed) {
        result = { ...this.snapshotState(), written: false, writeError: 'disposed' }
        return
      }
      if (options?.isWriteHeld?.()) {
        result = { ...this.snapshotState(), written: false, writeError: 'wsl-move-write-held' }
        return
      }
      let initialResolvedPath: string | null = null
      for (let attempt = 0; attempt <= MAX_CONFLICT_RETRIES; attempt += 1) {
        if (options?.isWriteHeld?.()) {
          result = { ...this.snapshotState(), written: false, writeError: 'wsl-move-write-held' }
          return
        }
        const disk = await readProjectOrderFile(this.filePath)
        if (disk.status === 'missing') {
          this.lastWrittenContent = null
          if (this.updateState({ status: 'missing', exists: false, projects: [] })) {
            this.emitOrderChanged()
          }
          result = { ...this.snapshotState(), written: false }
          return
        }
        if (disk.status === 'invalid') {
          // Never overwrite a malformed file; expose invalid state so callers fall back to manual order.
          if (
            this.updateState({ status: 'invalid', exists: true, projects: [], error: disk.error })
          ) {
            this.emitOrderChanged()
          }
          result = { ...this.snapshotState(), written: false, writeError: disk.error }
          return
        }
        if (initialResolvedPath === null) {
          initialResolvedPath = disk.snapshot.resolvedPath
        } else if (disk.snapshot.resolvedPath !== initialResolvedPath) {
          // Symlink switched targets between conflict retries; never write into the new target.
          await this.refreshFromDiskInternal({ notifyListeners: true })
          await this.watcher.ensure()
          result = {
            ...this.snapshotState(),
            written: false,
            writeError: 'Project order symlink target changed before commit'
          }
          return
        }

        const merged = mergeCanonicalProjectOrder(disk.projects, visibleCanonicalKeys)
        if (merged.length > MAX_CANONICAL_PROJECT_ORDER_ENTRIES) {
          this.updateState({ status: 'ok', exists: true, projects: disk.projects })
          result = {
            ...this.snapshotState(),
            written: false,
            writeError: `Project order file would exceed ${MAX_CANONICAL_PROJECT_ORDER_ENTRIES} entries`
          }
          return
        }

        if (canonicalProjectOrdersEqual(disk.projects, merged)) {
          if (this.updateState({ status: 'ok', exists: true, projects: disk.projects })) {
            this.emitOrderChanged()
          }
          await this.watcher.ensure()
          result = { ...this.snapshotState(), written: false }
          return
        }

        const content = formatProjectOrderDocument(merged, disk.document)
        this.lastWrittenContent = content
        const writeResult = await writeProjectOrderFileAtomic(
          this.filePath,
          content,
          disk.snapshot,
          {
            isWriteHeld: options?.isWriteHeld
          }
        )
        if (writeResult.written) {
          if (this.updateState({ status: 'ok', exists: true, projects: merged })) {
            this.emitOrderChanged()
          }
          await this.watcher.ensure()
          result = { ...this.snapshotState(), written: true }
          return
        }

        this.lastWrittenContent = null
        if (writeResult.reason === 'conflict' && attempt < MAX_CONFLICT_RETRIES) {
          continue
        }
        if (writeResult.reason === 'target-changed') {
          // Abort without writing to the new symlink target; refresh state and watcher for the new target.
          await this.refreshFromDiskInternal({ notifyListeners: true })
          await this.watcher.ensure()
          result = { ...this.snapshotState(), written: false, writeError: writeResult.error }
          return
        }
        if (writeResult.reason === 'missing') {
          if (this.updateState({ status: 'missing', exists: false, projects: [] })) {
            this.emitOrderChanged()
          }
          result = { ...this.snapshotState(), written: false, writeError: writeResult.error }
          return
        }
        // Keep the last valid disk state instead of publishing an unpersisted order.
        this.updateState({ status: 'ok', exists: true, projects: disk.projects })
        result = { ...this.snapshotState(), written: false, writeError: writeResult.error }
        return
      }
    })
    return result
  }

  dispose(): void {
    this.disposed = true
    this.unregisterActiveProvider?.()
    this.watcher.dispose()
    this.listeners.clear()
  }

  private snapshotState(): ProjectOrderFileState {
    return {
      status: this.state.status,
      exists: this.state.exists,
      projects: [...this.state.projects],
      revision: this.state.revision,
      ...(this.state.error ? { error: this.state.error } : {})
    }
  }

  private enqueue(task: () => Promise<void>): Promise<void> {
    const next = this.queue.then(task, task)
    this.queue = next.catch(() => undefined)
    return next
  }

  private async refreshFromDiskInternal(options: { notifyListeners: boolean }): Promise<void> {
    const disk = await readProjectOrderFile(this.filePath)
    if (disk.status === 'missing') {
      this.lastWrittenContent = null
      const changed = this.updateState({ status: 'missing', exists: false, projects: [] })
      if (changed && options.notifyListeners) {
        this.emitOrderChanged()
      }
      return
    }
    if (disk.status === 'invalid') {
      this.lastWrittenContent = null
      const changed = this.updateState({
        status: 'invalid',
        exists: true,
        projects: [],
        error: disk.error
      })
      if (changed && options.notifyListeners) {
        this.emitOrderChanged()
      }
      return
    }
    if (this.lastWrittenContent !== null && disk.rawContent === this.lastWrittenContent) {
      return
    }
    this.lastWrittenContent = null
    const changed = this.updateState({ status: 'ok', exists: true, projects: disk.projects })
    if (changed && options.notifyListeners) {
      this.emitOrderChanged()
    }
  }

  private updateState(next: Omit<ProjectOrderFileState, 'revision'>): boolean {
    const same =
      this.state.status === next.status &&
      this.state.exists === next.exists &&
      this.state.error === next.error &&
      canonicalProjectOrdersEqual(this.state.projects, next.projects)
    if (same) {
      return false
    }
    this.state = {
      status: next.status,
      exists: next.exists,
      projects: [...next.projects],
      revision: this.state.revision + 1,
      ...(next.error ? { error: next.error } : {})
    }
    return true
  }

  private emitOrderChanged(): void {
    const snapshot = this.snapshotState()
    this.onCanonicalOrderChanged?.(snapshot)
    for (const listener of this.listeners) {
      listener(snapshot)
    }
  }
}

export async function startProjectOrderFileSync(
  options: ProjectOrderFileSyncOptions,
  registerCleanup: (cleanup: () => void) => void
): Promise<ProjectOrderFileSync> {
  const sync = new ProjectOrderFileSync(options)
  registerCleanup(() => sync.dispose())
  await sync.start().catch(() => undefined)
  return sync
}
