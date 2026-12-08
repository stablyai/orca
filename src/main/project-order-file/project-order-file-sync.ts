import type { PersistedUIState } from '../../shared/orca-profiles/persisted-ui-state-types'
import type { ManualRepoOrderEntry } from '../../shared/ui-chrome/ui-chrome-types'
import type { Repo } from '../../shared/repository/repo-types'
import { getRepoHostIdentityForParts } from '../../shared/repository/repo-host-identity'
import {
  getManualRepoOrder,
  normalizeManualRepoOrder
} from '../../shared/repository/manual-repo-order'
import {
  applyRepoOrder,
  canonicalProjectOrdersEqual,
  mergeCanonicalProjectOrder,
  type ProjectOrderFileState
} from '../../shared/project-order-file/canonical-project-order'
import { formatProjectOrderDocument } from '../../shared/project-order-file/project-order-file-document'
import {
  getProjectOrderFilePath,
  readProjectOrderFile,
  writeProjectOrderFileAtomic
} from './project-order-file-io'
import { ProjectOrderFileWatcher } from './project-order-file-watcher'

export type ProjectOrderFileStoreAdapter = {
  getRepos: () => Repo[]
  getUI: () => Pick<PersistedUIState, 'manualRepoOrder'>
  updateUI: (updates: Partial<PersistedUIState>) => void
  onStateWritten?: (listener: (domains: readonly string[] | undefined) => void) => () => void
}

export type ProjectOrderFileSyncOptions = {
  homePath: string
  store: ProjectOrderFileStoreAdapter
  onOrderChanged?: (state: ProjectOrderFileState) => void
  onStoreManualOrderApplied?: () => void
  debounceMs?: number
}

const DEFAULT_WATCH_DEBOUNCE_MS = 150

function manualEntryKey(entry: ManualRepoOrderEntry): string {
  return getRepoHostIdentityForParts(entry.repoId, entry.hostId)
}

function manualOrdersEqual(
  left: readonly ManualRepoOrderEntry[],
  right: readonly ManualRepoOrderEntry[]
): boolean {
  if (left.length !== right.length) {
    return false
  }
  for (let i = 0; i < left.length; i += 1) {
    if (left[i]!.hostId !== right[i]!.hostId || left[i]!.repoId !== right[i]!.repoId) {
      return false
    }
  }
  return true
}

// Reorder this host's own entries in place while preserving other paired hosts' entries in manualRepoOrder.
function mergeLocalManualRepoOrder(
  existing: readonly ManualRepoOrderEntry[],
  reorderedOwn: readonly ManualRepoOrderEntry[]
): ManualRepoOrderEntry[] {
  if (reorderedOwn.length === 0) {
    return [...existing]
  }
  if (existing.length === 0) {
    return [...reorderedOwn]
  }
  const ownSet = new Set(reorderedOwn.map(manualEntryKey))
  const existingSet = new Set(existing.map(manualEntryKey))
  const ownInExisting = reorderedOwn.filter((entry) => existingSet.has(manualEntryKey(entry)))
  const ownNotInExisting = reorderedOwn.filter((entry) => !existingSet.has(manualEntryKey(entry)))
  let cursor = 0
  const merged = existing.map((entry) =>
    ownSet.has(manualEntryKey(entry)) ? ownInExisting[cursor++]! : entry
  )
  return ownNotInExisting.length > 0 ? [...merged, ...ownNotInExisting] : merged
}

export class ProjectOrderFileSync {
  private readonly filePath: string
  private readonly store: ProjectOrderFileStoreAdapter
  private readonly listeners = new Set<(state: ProjectOrderFileState) => void>()
  private readonly onStoreManualOrderApplied?: () => void
  private readonly watcher: ProjectOrderFileWatcher

  private state: ProjectOrderFileState = { exists: false, projects: [] }
  private initialized = false
  private disposed = false
  private lastWrittenContent: string | null = null
  private unsubscribeStoreWritten: (() => void) | null = null
  private queue: Promise<void> = Promise.resolve()

  constructor(options: ProjectOrderFileSyncOptions) {
    this.filePath = getProjectOrderFilePath(options.homePath)
    this.store = options.store
    this.onStoreManualOrderApplied = options.onStoreManualOrderApplied
    if (options.onOrderChanged) {
      this.listeners.add(options.onOrderChanged)
    }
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
      if (!this.unsubscribeStoreWritten && this.store.onStateWritten) {
        this.unsubscribeStoreWritten = this.store.onStateWritten((domains) => {
          if (!this.disposed && (!domains || domains.includes('repos'))) {
            this.applyCanonicalOrderToStore()
          }
        })
      }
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
    return { exists: this.state.exists, projects: [...this.state.projects] }
  }

  async recordOrder(visibleCanonicalKeys: readonly string[]): Promise<ProjectOrderFileState> {
    await this.enqueue(async () => {
      if (this.disposed) {
        return
      }
      const disk = await readProjectOrderFile(this.filePath)
      if (disk.status === 'missing') {
        const changed = this.updateState({ exists: false, projects: [] })
        if (changed) {
          this.emitOrderChanged()
        }
        return
      }
      if (disk.status === 'invalid') {
        // Never overwrite a malformed file; wait until the user fixes it.
        return
      }
      const merged = mergeCanonicalProjectOrder(disk.projects, visibleCanonicalKeys)
      if (!canonicalProjectOrdersEqual(disk.projects, merged)) {
        const content = formatProjectOrderDocument(merged, disk.document)
        this.lastWrittenContent = content
        const writeResult = await writeProjectOrderFileAtomic(this.filePath, content)
        if (!writeResult.written) {
          this.lastWrittenContent = null
        }
      }
      this.updateState({ exists: true, projects: merged })
      this.applyCanonicalOrderToStore()
      await this.watcher.ensure()
    })
    return { exists: this.state.exists, projects: [...this.state.projects] }
  }

  dispose(): void {
    this.disposed = true
    if (this.unsubscribeStoreWritten) {
      this.unsubscribeStoreWritten()
      this.unsubscribeStoreWritten = null
    }
    this.watcher.dispose()
    this.listeners.clear()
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
      const changed = this.updateState({ exists: false, projects: [] })
      if (changed && options.notifyListeners) {
        this.emitOrderChanged()
      }
      return
    }
    if (disk.status === 'invalid') {
      return
    }
    if (this.lastWrittenContent !== null && disk.rawContent === this.lastWrittenContent) {
      return
    }
    this.lastWrittenContent = null
    const changed = this.updateState({ exists: true, projects: disk.projects })
    if (disk.projects.length > 0) {
      this.applyCanonicalOrderToStore()
    }
    if (changed && options.notifyListeners) {
      this.emitOrderChanged()
    }
  }

  private updateState(next: ProjectOrderFileState): boolean {
    const same =
      this.state.exists === next.exists &&
      canonicalProjectOrdersEqual(this.state.projects, next.projects)
    if (same) {
      return false
    }
    this.state = { exists: next.exists, projects: [...next.projects] }
    return true
  }

  private applyCanonicalOrderToStore(): void {
    if (!this.state.exists || this.state.projects.length === 0) {
      return
    }
    const ownRepos = this.store.getRepos()
    if (ownRepos.length <= 1) {
      return
    }
    const ui = this.store.getUI()
    const existingManual = normalizeManualRepoOrder(ui.manualRepoOrder)
    const orderedOwn = applyRepoOrder(ownRepos, existingManual, this.state.projects)
    const nextManual = mergeLocalManualRepoOrder(existingManual, getManualRepoOrder(orderedOwn))
    if (manualOrdersEqual(existingManual, nextManual)) {
      return
    }
    this.store.updateUI({ manualRepoOrder: nextManual })
    this.onStoreManualOrderApplied?.()
  }

  private emitOrderChanged(): void {
    const snapshot: ProjectOrderFileState = {
      exists: this.state.exists,
      projects: [...this.state.projects]
    }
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
