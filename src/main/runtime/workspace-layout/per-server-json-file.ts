// Debounced per-server JSON file shared by the paired-server overlay and last-seen stores.

import { randomUUID } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { isFileMissing } from '../../../shared/errors/errno-code'
import {
  readTextFileWithWindowsRetryAsync,
  renameFileWithWindowsRetry
} from '../../../shared/file-write/windows-retry-file-operations'
import { AtomicSnapshotWriter } from '../../persistence/atomic-snapshot-writer'

const DEFAULT_SAVE_DEBOUNCE_MS = 2_000

export class PerServerJsonFile<Entry> {
  readonly entries = new Map<string, Entry>()
  /** Servers edited since initialize; the async disk load must not overwrite them. */
  private readonly mutatedEnvs = new Set<string>()
  private readonly removedEnvs = new Set<string>()
  /** The disk's copy is not read yet, or could not be, so no save may replace it. */
  private unread = true
  private reading: Promise<void> | null = null
  private filePath = ''
  private onLoaded: ((environmentIds: readonly string[]) => void) | undefined
  private writer: AtomicSnapshotWriter | null = null
  private saveTimer: ReturnType<typeof setTimeout> | null = null
  private loadPromise: Promise<void> = Promise.resolve()
  private loadGeneration = 0
  /** Whether the disk's copy is in `entries`; before that a save could drop servers it holds. */
  private loaded = false
  private dirty = false
  private inFlightWrites = 0

  constructor(
    private readonly fileName: string,
    private readonly version: number,
    private readonly parse: (raw: unknown) => Map<string, Entry>,
    private readonly debounceMs = DEFAULT_SAVE_DEBOUNCE_MS,
    /** Adds the disk's copy of a server to the one edited before it was read; without it the edited one wins. */
    private readonly addStored?: (edited: Entry, stored: Entry) => void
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
    this.filePath = filePath
    this.onLoaded = onLoaded
    this.dirty = false
    this.inFlightWrites = 0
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

  remove(environmentId: string): boolean {
    this.mutatedEnvs.add(environmentId)
    this.removedEnvs.add(environmentId)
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
    if ((!this.dirty && this.inFlightWrites === 0) || !this.writer) {
      return
    }
    this.writer.writeSync(() => this.serialize())
    this.dirty = false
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
    } finally {
      this.writer?.close()
    }
  }

  private flushAtLast(): void {
    if (!this.unread || (!this.dirty && this.inFlightWrites === 0)) {
      this.flushSync()
      return
    }
    try {
      this.takeStored(readFileSync(this.filePath, 'utf8'))
    } catch (error) {
      if (!isFileMissing(error) && !this.setUnreadableAside()) {
        const beside = this.pathBeside('unsaved')
        this.unread = false
        new AtomicSnapshotWriter(() => beside).writeSync(() => this.serialize())
        return
      }
    }
    this.unread = false
    this.flushSync()
  }

  /** False when the file stays in place, where no save may replace it. */
  private setUnreadableAside(): boolean {
    try {
      return renameFileWithWindowsRetry(this.filePath, this.pathBeside('unreadable'))
    } catch (error) {
      return isFileMissing(error)
    }
  }

  /** A name of its own for each run: an earlier one can hold the only copy of its texts. */
  private pathBeside(what: 'unreadable' | 'unsaved'): string {
    return `${this.filePath}.${randomUUID()}.${what}`
  }

  scheduleSave(): void {
    this.dirty = true
    if (!this.writer || this.saveTimer) {
      return
    }
    this.saveTimer = setTimeout(() => {
      this.saveTimer = null
      if (!this.dirty || !this.writer) {
        return
      }
      const writer = this.writer
      const generation = this.loadGeneration
      this.dirty = false
      this.inFlightWrites += 1
      const write = (): Promise<void> => writer.write(() => this.serialize())
      void (this.unread ? this.read().then(write) : write())
        .catch(() => {
          if (this.writer === writer && this.loadGeneration === generation) {
            this.scheduleSave()
          }
        })
        .finally(() => {
          if (this.writer === writer) {
            this.inFlightWrites = Math.max(0, this.inFlightWrites - 1)
          }
        })
    }, this.debounceMs)
    this.saveTimer.unref?.()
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
    if (generation === this.loadGeneration) {
      this.unread = unread
      if (raw !== null) {
        this.takeStored(raw)
      }
    }
  }

  private takeStored(raw: string): void {
    let stored: Map<string, Entry>
    try {
      stored = this.parse(JSON.parse(raw))
    } catch {
      return // Damaged content starts empty.
    }
    const loadedEnvIds: string[] = []
    let differsFromDisk = false
    for (const [envId, entry] of stored) {
      const edited = this.entries.get(envId)
      const addStored = this.removedEnvs.has(envId) ? undefined : this.addStored
      if (this.mutatedEnvs.has(envId) && (edited || !addStored)) {
        differsFromDisk ||= !edited || addStored !== undefined
        if (!edited || !addStored) {
          continue
        }
        addStored(edited, entry)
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
  }

  private serialize(): string {
    if (this.unread) {
      throw new Error(`${this.fileName} could not be read`)
    }
    return JSON.stringify({ version: this.version, servers: Object.fromEntries(this.entries) })
  }
}
