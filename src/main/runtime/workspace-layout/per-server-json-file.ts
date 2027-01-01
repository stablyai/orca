// Debounced per-server JSON file shared by the paired-server overlay and last-seen stores.

import { join } from 'node:path'
import { errnoCodeOrUnknown, isFileMissing } from '#shared/errors/errno-code'
import { readTextFileWithWindowsRetryAsync } from '#shared/file-write/windows-retry-file-operations'
import { startSpan } from '../../observability/tracer'
import { AtomicSnapshotWriter } from '../../persistence/atomic-snapshot-writer'
import {
  pathForUnsaved,
  readFileCopies,
  readOrSetAside,
  removeFileCopies,
  removeFileCopiesNow
} from './per-server-file-copies'

const DEFAULT_SAVE_DEBOUNCE_MS = 2_000

export class PerServerJsonFile<Entry> {
  runId?: string
  readonly entries = new Map<string, Entry>()
  /** Servers edited since initialize; the async disk load must not overwrite them. */
  private readonly mutatedEnvs = new Set<string>()
  private readonly removedEnvs = new Set<string>()
  /** The disk's copy is not read yet, or could not be, so no save may replace it. */
  private unread = true
  private reading: Promise<void> | null = null
  /** Copies from earlier runs whose content is in `entries`; they go once a save holds it. */
  private readCopies: string[] = []
  private filePath = ''
  private onLoaded: ((environmentIds: readonly string[]) => void) | undefined
  private writer: AtomicSnapshotWriter | null = null
  private saveTimer: ReturnType<typeof setTimeout> | null = null
  private loadPromise: Promise<void> = Promise.resolve()
  private loadGeneration = 0
  /** Whether the disk's copy is in `entries`; before that a save could drop servers it holds. */
  private loaded = false
  private dirty = false
  private saveFailing = false
  private flushing: Promise<void> | null = null

  constructor(
    private readonly fileName: string,
    private readonly version: number,
    private readonly parse: (raw: unknown, runId?: string) => Map<string, Entry>,
    private readonly debounceMs = DEFAULT_SAVE_DEBOUNCE_MS,
    /** Adds a copy of a server that was read after windows could have edited it; without it the one here wins. */
    private readonly addLate?: (current: Entry | undefined, late: Entry) => Entry
  ) {}

  initialize(
    profileDirectory: string,
    onLoaded?: (environmentIds: readonly string[]) => void
  ): void {
    if (this.saveTimer) {
      clearTimeout(this.saveTimer)
      this.saveTimer = null
    }
    this.writer?.close()
    const filePath = join(profileDirectory, this.fileName)
    this.writer = new AtomicSnapshotWriter(() => filePath, { skipUnchanged: true })
    this.loadGeneration += 1
    this.entries.clear()
    this.mutatedEnvs.clear()
    this.removedEnvs.clear()
    this.unread = true
    this.reading = null
    this.readCopies = []
    this.filePath = filePath
    this.onLoaded = onLoaded
    this.dirty = false
    this.saveFailing = false
    this.flushing = null
    this.loaded = false
    const generation = this.loadGeneration
    this.loadPromise = this.read().then(() => {
      this.loaded ||= generation === this.loadGeneration
    })
  }

  ready(): Promise<void> {
    return this.loadPromise
  }

  markMutated(environmentId: string): void {
    this.mutatedEnvs.add(environmentId)
  }

  get isUnread(): boolean {
    return this.unread
  }

  get isLoaded(): boolean {
    return this.loaded
  }

  /** `keepsUnread`: what a file that is still unread holds of this server is not removed with it. */
  remove(environmentId: string, keepsUnread = false): boolean {
    this.mutatedEnvs.add(environmentId)
    if (!keepsUnread) {
      this.removedEnvs.add(environmentId)
    }
    const removed = this.entries.delete(environmentId)
    if (removed || this.unread) {
      this.scheduleSave()
    }
    return removed
  }

  flushSync(): void {
    if (this.saveTimer) {
      clearTimeout(this.saveTimer)
      this.saveTimer = null
    }
    if ((!this.dirty && !this.flushing) || !this.writer) {
      return
    }
    this.writer.writeSync(() => this.serialize())
    this.dirty = false
    this.saveFailing = false
  }

  assertLoaded(): void {
    if (!this.writer || !this.loaded) {
      throw new Error(`${this.fileName} is not open`)
    }
    if (this.unread) {
      void this.read()
      throw new Error(`${this.fileName} could not be read`)
    }
  }

  /** Writes now; throws when nothing reached the disk, and a later save still carries the change. */
  flushOrThrow(): void {
    this.assertLoaded()
    this.dirty = true
    try {
      this.flushSync()
    } catch (error) {
      this.scheduleSave()
      throw error
    }
  }

  dispose(): void {
    this.loadGeneration += 1
    try {
      this.flushAtLast()
      removeFileCopiesNow(this.readCopies.splice(0))
    } finally {
      this.writer?.close()
    }
  }

  private flushAtLast(): void {
    if (!this.unread || (!this.dirty && !this.flushing)) {
      this.flushSync()
      return
    }
    const { copy, isInPlace } = readOrSetAside(this.filePath)
    if (isInPlace) {
      new AtomicSnapshotWriter(() => pathForUnsaved(this.filePath)).writeSync(() => this.content())
      // Still unread, and nothing is left to save: a later call must not replace the file either.
      this.dirty = false
      this.flushing = null
      return
    }
    if (copy && this.takeStored(copy.raw, true) && copy.path !== this.filePath) {
      this.readCopies.push(copy.path)
    }
    this.unread = false
    this.flushSync()
  }

  scheduleSave(): void {
    this.dirty = true
    if (!this.writer || this.saveTimer) {
      return
    }
    this.saveTimer = setTimeout(() => {
      void this.flushPending().catch(() => {})
    }, this.debounceMs)
    this.saveTimer.unref?.()
  }

  async flushPending(): Promise<void> {
    if (this.saveTimer) {
      clearTimeout(this.saveTimer)
    }
    this.saveTimer = null
    const writer = this.writer
    if (!this.dirty || !writer) {
      return this.flushing ?? writer?.waitForPendingWrite()
    }
    // A repeated save must also wait for the read before the writer starts.
    const flush = this.writePending(writer).finally(() => {
      if (this.flushing === flush) {
        this.flushing = null
      }
    })
    this.flushing = flush
    return flush
  }

  private async writePending(writer: AtomicSnapshotWriter): Promise<void> {
    const generation = this.loadGeneration
    this.dirty = false
    try {
      if (this.unread) {
        await this.read()
      }
      const readCopies = this.readCopies
      await writer.write(() => this.serialize())
      if (this.writer === writer) {
        this.saveFailing = false
      }
      if (readCopies.length > 0 && this.readCopies === readCopies) {
        this.readCopies = []
        this.readCopies.push(...(await removeFileCopies(readCopies)))
      }
    } catch (error) {
      if (this.writer === writer && this.loadGeneration === generation) {
        this.scheduleSave()
        if (!this.saveFailing) {
          this.saveFailing = true
          startSpan('perServerFile.save', { attributes: { file: this.fileName } }).fail(
            errnoCodeOrUnknown(error)
          )
        }
      }
      throw error
    }
  }

  private read(): Promise<void> {
    const reading = (this.reading ??= this.loadFromDisk(this.filePath, this.loadGeneration).finally(
      () => {
        if (this.reading === reading) {
          this.reading = null
        }
      }
    ))
    return reading
  }

  private async loadFromDisk(filePath: string, generation: number): Promise<void> {
    let raw: string | null = null
    let unread = false
    try {
      raw = await readTextFileWithWindowsRetryAsync(filePath)
    } catch (error) {
      unread = !isFileMissing(error)
      if (unread && !this.loaded) {
        console.warn(`[per-server-json-file] Could not read ${this.fileName}:`, error)
      }
    }
    const copies = unread ? [] : await readFileCopies(filePath)
    if (generation !== this.loadGeneration) {
      return
    }
    this.unread = unread
    if (raw !== null) {
      this.takeStored(raw, this.loaded)
    }
    const read = copies.filter((copy) => this.takeStored(copy.raw, true))
    if (read.length > 0) {
      this.readCopies = [...this.readCopies, ...read.map(({ path }) => path)]
      this.scheduleSave()
    }
  }

  /** `isLate`: windows may have read their servers without this. Returns whether it held any. */
  private takeStored(raw: string, isLate: boolean): boolean {
    let stored: Map<string, Entry>
    try {
      stored = this.parse(JSON.parse(raw), isLate ? undefined : this.runId)
    } catch {
      return false // Damaged content starts empty.
    }
    const loadedEnvIds: string[] = []
    let differsFromDisk = false
    for (const [envId, entry] of stored) {
      const isEdited = this.mutatedEnvs.has(envId)
      if (this.removedEnvs.has(envId)) {
        differsFromDisk = true
        continue
      }
      if (this.addLate && (isLate || isEdited)) {
        differsFromDisk = true
        this.entries.set(envId, this.addLate(this.entries.get(envId), entry))
      } else if (isEdited || (isLate && this.entries.has(envId))) {
        differsFromDisk ||= !this.entries.has(envId)
        continue
      } else {
        this.entries.set(envId, entry)
      }
      loadedEnvIds.push(envId)
    }
    if (differsFromDisk) {
      this.scheduleSave()
    }
    if (loadedEnvIds.length > 0) {
      this.onLoaded?.(loadedEnvIds)
    }
    return stored.size > 0
  }

  private serialize(): string {
    if (this.unread) {
      throw new Error(`${this.fileName} could not be read`)
    }
    return this.content()
  }

  private content(): string {
    return JSON.stringify({
      version: this.version,
      run: this.runId,
      servers: Object.fromEntries(this.entries)
    })
  }
}
