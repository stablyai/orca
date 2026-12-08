import {
  MAX_CANONICAL_PROJECT_ORDER_ENTRIES,
  canonicalProjectOrdersEqual,
  mergeCanonicalProjectOrder,
  type ProjectOrderFileState,
  type RecordProjectOrderFileResult
} from '../../shared/project-order-file/canonical-project-order'
import { formatProjectOrderDocument } from '../../shared/project-order-file/project-order-file-document'
import {
  setActiveCanonicalProjectOrderProvider,
  setActiveCanonicalProjectOrderRecorder
} from './active-canonical-project-order'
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
  private readonly unregisterActiveRecorder: (() => void) | null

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
    this.unregisterActiveRecorder =
      options.registerAsActiveProvider !== false
        ? setActiveCanonicalProjectOrderRecorder((keys) => this.recordOrder(keys))
        : null
    this.watcher = new ProjectOrderFileWatcher(
      this.filePath,
      options.debounceMs ?? DEFAULT_WATCH_DEBOUNCE_MS,
      () => {
        void this.enqueue(async () => {
          if (!this.disposed) {
            await this.ensureWatchedAndRefresh(true)
          }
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
      if (!this.disposed) {
        await this.ensureWatchedAndRefresh(false)
        this.initialized = true
      }
    })
  }

  async getState(): Promise<ProjectOrderFileState> {
    await this.enqueue(async () => {
      if (!this.disposed && (!this.initialized || this.watcher.activeCount === 0)) {
        await this.ensureWatchedAndRefresh(false)
        this.initialized = true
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
        result = this.recordResult(false, 'disposed')
        return
      }
      let initialResolvedPath: string | null = null
      for (let attempt = 0; attempt <= MAX_CONFLICT_RETRIES; attempt += 1) {
        if (options?.isWriteHeld?.()) {
          result = this.recordResult(false, 'wsl-move-write-held')
          return
        }
        const disk = await readProjectOrderFile(this.filePath)
        if (disk.status === 'missing') {
          this.lastWrittenContent = null
          this.setStateAndEmit({ status: 'missing', exists: false, projects: [] })
          result = this.recordResult(false)
          return
        }
        if (disk.status === 'invalid') {
          this.lastWrittenContent = null
          this.setStateAndEmit({ status: 'invalid', exists: true, projects: [], error: disk.error })
          result = this.recordResult(false, disk.error)
          return
        }
        if (initialResolvedPath === null) {
          initialResolvedPath = disk.snapshot.resolvedPath
        } else if (disk.snapshot.resolvedPath !== initialResolvedPath) {
          await this.ensureWatchedAndRefresh(true)
          result = this.recordResult(false, 'Project order symlink target changed before commit')
          return
        }

        const merged = mergeCanonicalProjectOrder(disk.projects, visibleCanonicalKeys)
        if (merged.length > MAX_CANONICAL_PROJECT_ORDER_ENTRIES) {
          this.setStateAndEmit({ status: 'ok', exists: true, projects: disk.projects })
          result = this.recordResult(
            false,
            `Project order file would exceed ${MAX_CANONICAL_PROJECT_ORDER_ENTRIES} entries`
          )
          return
        }

        if (canonicalProjectOrdersEqual(disk.projects, merged)) {
          this.setStateAndEmit({ status: 'ok', exists: true, projects: disk.projects })
          await this.watcher.ensure()
          result = this.recordResult(false)
          return
        }

        let content: string
        try {
          content = formatProjectOrderDocument(merged, disk.document)
        } catch (error) {
          this.setStateAndEmit({ status: 'ok', exists: true, projects: disk.projects })
          result = this.recordResult(
            false,
            error instanceof Error ? error.message : 'Failed to serialize project order'
          )
          return
        }
        this.lastWrittenContent = content
        const writeResult = await writeProjectOrderFileAtomic(
          this.filePath,
          content,
          disk.snapshot,
          { isWriteHeld: options?.isWriteHeld }
        )
        if (writeResult.written) {
          this.setStateAndEmit({ status: 'ok', exists: true, projects: merged })
          await this.watcher.ensure()
          result = this.recordResult(true)
          return
        }

        this.lastWrittenContent = null
        if (writeResult.reason === 'conflict' && attempt < MAX_CONFLICT_RETRIES) {
          continue
        }
        if (writeResult.reason === 'target-changed') {
          await this.ensureWatchedAndRefresh(true)
          result = this.recordResult(false, writeResult.error)
          return
        }
        if (writeResult.reason === 'missing') {
          this.setStateAndEmit({ status: 'missing', exists: false, projects: [] })
          result = this.recordResult(false, writeResult.error)
          return
        }
        this.setStateAndEmit({ status: 'ok', exists: true, projects: disk.projects })
        result = this.recordResult(false, writeResult.error)
        return
      }
    })
    return result
  }

  dispose(): void {
    this.disposed = true
    this.unregisterActiveProvider?.()
    this.unregisterActiveRecorder?.()
    this.watcher.dispose()
    this.listeners.clear()
  }

  private recordResult(written: boolean, writeError?: string): RecordProjectOrderFileResult {
    return { ...this.snapshotState(), written, ...(writeError ? { writeError } : {}) }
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

  private async ensureWatchedAndRefresh(notifyListeners: boolean): Promise<void> {
    await this.watcher.ensure().catch(() => undefined)
    await this.refreshFromDiskInternal({ notifyListeners })
    await this.watcher.ensure().catch(() => undefined)
  }

  private setStateAndEmit(
    next: Omit<ProjectOrderFileState, 'revision'>,
    notifyListeners: boolean = true
  ): void {
    if (this.updateState(next) && notifyListeners) {
      this.emitOrderChanged()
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
      this.setStateAndEmit(
        { status: 'missing', exists: false, projects: [] },
        options.notifyListeners
      )
      return
    }
    if (disk.status === 'invalid') {
      this.lastWrittenContent = null
      this.setStateAndEmit(
        { status: 'invalid', exists: true, projects: [], error: disk.error },
        options.notifyListeners
      )
      return
    }
    if (this.lastWrittenContent !== null && disk.rawContent === this.lastWrittenContent) {
      return
    }
    this.lastWrittenContent = null
    this.setStateAndEmit(
      { status: 'ok', exists: true, projects: disk.projects },
      options.notifyListeners
    )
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
