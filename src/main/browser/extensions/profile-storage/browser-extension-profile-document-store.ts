import { readFileSync } from 'node:fs'
import { mkdir } from 'node:fs/promises'
import { join } from 'node:path'
import { isUnreadableError } from '#shared/secure-storage/secure-file'
import { setImmediate } from 'node:timers/promises'
import { readNodeFileWithinLimit } from '#shared/file-content/node-bounded-file-reader'
import { withTimeoutResult } from '#shared/concurrency/promise-timeout-fallback'
import {
  durableWriteTempPath,
  writeFileDurableIfCurrent
} from '../../../filesystem/durable-file-write'
import {
  deleteSweptDocuments,
  documentFileName,
  documentProfileDirectory,
  sweepCovers,
  type Sweep,
  type SweepScope
} from './browser-extension-profile-document-sweeps'

const SYNC_STORAGE_DIRECTORY = 'sync-storage'

const PERSIST_DELAY_MS = 250

/** Chrome's sync limits Orca enforces; the preload exposes them (and the write rates) to extensions. */
export const STORAGE_SYNC_QUOTAS = {
  QUOTA_BYTES: 102_400,
  QUOTA_BYTES_PER_ITEM: 8192,
  MAX_ITEMS: 512
}

// The 100 KiB quota counts raw keys. JSON escaping can expand those bytes sixfold.
const MAX_SYNC_DOCUMENT_BYTES =
  6 * STORAGE_SYNC_QUOTAS.QUOTA_BYTES + 4 * STORAGE_SYNC_QUOTAS.MAX_ITEMS + 2

const MAX_PENDING_BYTES = 8 * 1024 * 1024
const MAX_REQUEST_BYTES = MAX_PENDING_BYTES / 4

export class BrowserExtensionStorageError extends Error {}

// Estimate retained arguments without re-serializing them. Leave room for other callers.
function pendingBytes(args: unknown[], remaining: number): number {
  const limit = Math.min(remaining, MAX_REQUEST_BYTES)
  let bytes = 0
  const charge = (amount: number): void => {
    bytes += amount
    if (Math.max(1024, bytes) > limit) {
      throw new BrowserExtensionStorageError(
        bytes > MAX_REQUEST_BYTES
          ? 'Storage request is too large'
          : 'Too many pending storage requests'
      )
    }
  }
  const count = (value: unknown): void => {
    if (typeof value === 'string') {
      charge(value.length * 2)
    } else if (Array.isArray(value)) {
      charge(24 + value.length * 16)
      for (const item of value) {
        count(item)
      }
    } else if (isItems(value)) {
      charge(32)
      for (const key in value) {
        charge(32 + key.length * 2)
        count(value[key])
      }
    }
  }
  count(args)
  return Math.max(1024, bytes)
}

export type BrowserExtensionProfileDocumentItems = Record<string, unknown>

type StorageDocument = {
  items?: BrowserExtensionProfileDocumentItems
  loading?: Promise<BrowserExtensionProfileDocumentItems>
  readFailed?: boolean
  queuedBytes?: number
}

function isItems(value: unknown): value is BrowserExtensionProfileDocumentItems {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

/** A forget after the final save didn't delete anything, so its caller must not record it as done. */
function closedError(): Promise<void> {
  const rejected = Promise.reject(new Error('Extension storage is closed for quit'))
  rejected.catch(() => {})
  return rejected
}

const storesToCloseOnQuit = new Set<BrowserExtensionProfileDocumentStore>()
let quitClosing = false

/** Production stores join the final save on quit; one created after it starts is closed at once. */
export function closeBrowserExtensionProfileDocumentStoreOnQuit(
  store: BrowserExtensionProfileDocumentStore
): void {
  storesToCloseOnQuit.add(store)
  if (quitClosing) {
    void store.close()
  }
}

/** Final save of every production store this run created; never rejects. */
export function closeBrowserExtensionProfileDocumentStores(): Promise<void> {
  quitClosing = true
  return Promise.allSettled([...storesToCloseOnQuit].map((store) => store.close())).then(() => {})
}

/**
 * Memory is the source of truth; disk work (writes and forget deletes, in request order) runs off
 * the main thread, one pass at a time, because durable writes fsync twice per file.
 */
export class BrowserExtensionProfileDocumentStore {
  /** Profile → extension → items. */
  private readonly cache = new Map<string, Map<string, StorageDocument>>()
  /** Profile → extensions whose items are not on disk yet. */
  private readonly dirty = new Map<string, Set<string>>()
  /** Forgets not on disk yet, oldest first; a running pass keeps its sweeps here until done. */
  private sweeps: Sweep[] = []
  private timer: NodeJS.Timeout | null = null
  private running: Promise<boolean> | null = null
  private passRequested = false
  private closing = false
  private closed = false
  private queuedBytes = 0

  constructor(
    private readonly rootDirectory: string,
    /** declarativeNetRequest state reuses this store under its own directory. */
    private readonly directoryName = SYNC_STORAGE_DIRECTORY
  ) {}

  private document(profileId: string, extensionId: string): StorageDocument {
    let byExtension = this.cache.get(profileId)
    if (!byExtension) {
      byExtension = new Map()
      this.cache.set(profileId, byExtension)
    }
    let document = byExtension.get(extensionId)
    if (!document) {
      // Don't reload a file that a queued forget will delete.
      const forgotten = this.sweeps.some((sweep) =>
        sweepCovers(sweep.scope, profileId, extensionId)
      )
      document = forgotten ? { items: {} } : {}
      byExtension.set(extensionId, document)
    }
    return document
  }

  /** Share the first read, then run each storage.sync operation against the latest items. */
  async withSyncItems<T>(
    profileId: string,
    extensionId: string,
    apply: (items: BrowserExtensionProfileDocumentItems) => T,
    args: unknown[] = []
  ): Promise<T> {
    if (this.closing) {
      throw new BrowserExtensionStorageError('Extension storage is closed for quit')
    }
    const document = this.document(profileId, extensionId)
    if (!document.items || document.loading) {
      // Reserve one full request for a different document's first read.
      const budget = document.loading ? MAX_PENDING_BYTES - MAX_REQUEST_BYTES : MAX_PENDING_BYTES
      const queued = document.queuedBytes ?? 0
      const bytes = pendingBytes(
        args,
        Math.min(MAX_PENDING_BYTES / 2 - queued, budget - this.queuedBytes)
      )
      document.queuedBytes = queued + bytes
      this.queuedBytes += bytes
      // Writers fire onChanged from the reply, so send each reply before the next event.
      const pending = document.loading
      const loading =
        pending?.finally(() => setImmediate()) ?? this.loadSyncItems(profileId, extensionId)
      document.loading = loading
      let items: BrowserExtensionProfileDocumentItems
      try {
        items = await loading
      } catch (error) {
        // Allow retries while the other callers are still receiving the original failure.
        if (!pending) {
          delete document.loading
        }
        if (!document.readFailed && error instanceof Error) {
          document.readFailed = true
          console.warn(
            '[browser-extensions] Could not read extension storage',
            'code' in error ? error.code : error.name
          )
        }
        throw new BrowserExtensionStorageError('Could not read the saved items', { cause: error })
      } finally {
        document.queuedBytes -= bytes
        this.queuedBytes -= bytes
        if (document.loading === loading) {
          delete document.loading
        }
      }
      if (this.closed || this.cache.get(profileId)?.get(extensionId) !== document) {
        throw new BrowserExtensionStorageError('Extension storage was reset')
      }
      document.items ??= items
    } else {
      // Apply the same request size limit to cached documents.
      pendingBytes(args, MAX_PENDING_BYTES)
    }
    return apply(document.items)
  }

  read(profileId: string, extensionId: string): BrowserExtensionProfileDocumentItems {
    const document = this.document(profileId, extensionId)
    if (!document.items) {
      if (this.directoryName === SYNC_STORAGE_DIRECTORY) {
        throw new Error('Extension storage has not been loaded')
      }
      document.items = this.load(profileId, extensionId)
    }
    return document.items
  }

  write(profileId: string, extensionId: string, items: BrowserExtensionProfileDocumentItems): void {
    // Closed for quit: changing memory now would veto the final save of earlier writes.
    if (this.closed) {
      return
    }
    const document = this.cache.get(profileId)?.get(extensionId)
    if (!document?.items) {
      throw new Error('Extension storage has not been loaded')
    }
    document.items = items
    this.markDirty(profileId, extensionId)
    this.schedulePersist()
  }

  /** Settles once the files are deleted; memory forgets at once. */
  forgetExtension(extensionId: string): Promise<void> {
    if (this.closing) {
      return closedError()
    }
    for (const byExtension of this.cache.values()) {
      byExtension.delete(extensionId)
    }
    for (const dirty of this.dirty.values()) {
      dirty.delete(extensionId)
    }
    return this.queueSweep({ kind: 'extension', extensionId })
  }

  forgetProfileExtension(profileId: string, extensionId: string): Promise<void> {
    if (this.closing) {
      return closedError()
    }
    this.cache.get(profileId)?.delete(extensionId)
    this.dirty.get(profileId)?.delete(extensionId)
    return this.queueSweep({ kind: 'profileExtension', profileId, extensionId })
  }

  /** Drops one profile's items of every extension not in `extensionIds`. */
  forgetExtensionsExcept(profileId: string, extensionIds: ReadonlySet<string>): Promise<void> {
    if (this.closing) {
      return closedError()
    }
    const cached = this.cache.get(profileId)
    for (const extensionId of cached?.keys() ?? []) {
      if (!extensionIds.has(extensionId)) {
        cached?.delete(extensionId)
        this.dirty.get(profileId)?.delete(extensionId)
      }
    }
    return this.queueSweep({
      kind: 'profileExcept',
      profileId,
      extensionIds: new Set(extensionIds)
    })
  }

  forgetProfile(profileId: string): Promise<void> {
    if (this.closing) {
      return closedError()
    }
    this.cache.delete(profileId)
    this.dirty.delete(profileId)
    return this.queueSweep({ kind: 'profile', profileId })
  }

  /** Saves what is pending; stops early only if a pass that tried work saved nothing (e.g. disk full). */
  async flush(): Promise<void> {
    if (this.timer) {
      clearTimeout(this.timer)
      this.timer = null
    }
    for (;;) {
      while (this.running) {
        await this.running
      }
      if (!this.hasPendingWork() || !(await this.runPass())) {
        return
      }
    }
  }

  /** Final save on quit; later writes are ignored and forgets refused, as after the old last quit save. */
  async close(): Promise<void> {
    this.closing = true
    // Let accepted calls finish before the last save. No new calls can join these queues.
    const pending: Promise<BrowserExtensionProfileDocumentItems>[] = []
    for (const profile of this.cache.values()) {
      for (const document of profile.values()) {
        if (document.loading) {
          pending.push(document.loading)
        }
      }
    }
    if (pending.length > 0) {
      const drained = await withTimeoutResult(Promise.allSettled(pending), 2_000)
      if (!drained.ok) {
        console.warn('[browser-extensions] Timed out waiting for storage reads before quit')
      }
    }
    this.closed = true
    await this.flush()
  }

  private queueSweep(scope: SweepScope): Promise<void> {
    let settle!: Sweep['settle']
    const done = new Promise<void>((resolve, reject) => {
      settle = (error) => (error === undefined ? resolve() : reject(error))
    })
    // Callers that don't await still get the deletion; only the first failure is reported.
    done.catch(() => {})
    this.sweeps.push({ scope, done, settle })
    // Callers wait for the delete, so don't debounce it.
    void this.runPass()
    return done
  }

  private markDirty(profileId: string, extensionId: string): void {
    const dirty = this.dirty.get(profileId) ?? new Set()
    dirty.add(extensionId)
    this.dirty.set(profileId, dirty)
  }

  private hasPendingWork(): boolean {
    return this.sweeps.length > 0 || [...this.dirty.values()].some((ids) => ids.size > 0)
  }

  // Why debounce: extensions often write settings key by key in a burst.
  private schedulePersist(): void {
    if (this.timer) {
      return
    }
    this.timer = setTimeout(() => {
      this.timer = null
      void this.runPass()
    }, PERSIST_DELAY_MS)
  }

  /** One pass at a time; a request during a pass runs one more pass after it. Resolves false when nothing succeeded. */
  private runPass(): Promise<boolean> {
    if (this.running) {
      this.passRequested = true
      return this.running
    }
    this.running = this.persist().finally(() => {
      this.running = null
      if (this.passRequested) {
        this.passRequested = false
        void this.runPass()
      }
    })
    return this.running
  }

  private async persist(): Promise<boolean> {
    let progressed = false
    let failure: unknown = null
    // Take this pass's work in one step: a forget dropped every earlier dirty key it covers, so these
    // documents were all written after the queued sweeps, which therefore run first.
    const sweeps = [...this.sweeps]
    const jobs: {
      profileId: string
      extensionId: string
      items: BrowserExtensionProfileDocumentItems
    }[] = []
    for (const [profileId, extensionIds] of this.dirty) {
      for (const extensionId of extensionIds) {
        const items = this.cache.get(profileId)?.get(extensionId)?.items
        if (items) {
          jobs.push({ profileId, extensionId, items })
        }
      }
    }
    this.dirty.clear()
    const deleted = new Set<Sweep>()
    for (const sweep of sweeps) {
      try {
        await deleteSweptDocuments(sweep.scope, this.storageDirectory())
        deleted.add(sweep)
        sweep.settle()
        progressed = true
      } catch (error) {
        sweep.settle(error)
        failure = error
      }
    }
    this.sweeps = this.sweeps.filter((sweep) => !deleted.has(sweep))
    for (const { profileId, extensionId, items } of jobs) {
      // A newer write or a forget replaces the cached document; that write or delete owns the file.
      const isCurrent = () => this.cache.get(profileId)?.get(extensionId)?.items === items
      if (!isCurrent()) {
        continue
      }
      // Written after a forget whose delete failed: keep the delete first.
      if (this.sweeps.some((sweep) => sweepCovers(sweep.scope, profileId, extensionId))) {
        this.markDirty(profileId, extensionId)
        continue
      }
      const directory = this.profileDirectory(profileId)
      const target = join(directory, this.fileName(extensionId))
      try {
        await mkdir(directory, { recursive: true })
        await writeFileDurableIfCurrent(
          durableWriteTempPath(target),
          target,
          JSON.stringify(items),
          isCurrent
        )
        progressed = true
      } catch (error) {
        failure = error
        if (isCurrent()) {
          this.markDirty(profileId, extensionId)
        }
      }
    }
    if (failure !== null) {
      console.warn('[browser-extensions] Could not save extension storage:', failure)
    }
    return progressed || failure === null
  }

  private async loadSyncItems(
    profileId: string,
    extensionId: string
  ): Promise<BrowserExtensionProfileDocumentItems> {
    const path = join(this.profileDirectory(profileId), this.fileName(extensionId))
    try {
      const { buffer, stats } = await readNodeFileWithinLimit(path, MAX_SYNC_DOCUMENT_BYTES, {
        regularFileOnly: true
      })
      if (buffer.length === stats.size) {
        const raw: unknown = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(buffer))
        if (isItems(raw)) {
          return raw
        }
      }
      throw new Error('Invalid extension storage')
    } catch (error) {
      if (error instanceof Error && 'code' in error && error.code === 'ENOENT') {
        return {}
      }
      throw error
    }
  }

  private load(profileId: string, extensionId: string): BrowserExtensionProfileDocumentItems {
    // A queued forget will delete this file; don't bring its items back meanwhile.
    if (this.sweeps.some((sweep) => sweepCovers(sweep.scope, profileId, extensionId))) {
      return {}
    }
    try {
      const raw: unknown = JSON.parse(
        readFileSync(join(this.profileDirectory(profileId), this.fileName(extensionId)), 'utf8')
      )
      return isItems(raw) ? raw : {}
    } catch (error) {
      // The items are still in the file; starting empty would let the next write replace them.
      if (isUnreadableError(error)) {
        throw error
      }
      return {}
    }
  }

  private storageDirectory(): string {
    return join(this.rootDirectory, this.directoryName)
  }

  private profileDirectory(profileId: string): string {
    return documentProfileDirectory(this.storageDirectory(), profileId)
  }

  private fileName(extensionId: string): string {
    return documentFileName(extensionId)
  }
}
