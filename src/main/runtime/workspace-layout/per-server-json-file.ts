// Debounced per-server JSON file shared by the paired-server overlay and last-seen stores.

import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { AtomicSnapshotWriter } from '../../persistence/atomic-snapshot-writer'

const DEFAULT_SAVE_DEBOUNCE_MS = 2_000

export class PerServerJsonFile<Entry> {
  readonly entries = new Map<string, Entry>()
  /** Servers edited since initialize; the async disk load must not overwrite them. */
  private readonly mutatedEnvs = new Set<string>()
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
    private readonly debounceMs = DEFAULT_SAVE_DEBOUNCE_MS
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
    this.dirty = false
    this.inFlightWrites = 0
    this.loaded = false
    const generation = this.loadGeneration
    this.loadPromise = this.loadFromDisk(filePath, generation, onLoaded).then(() => {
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
    const removed = this.entries.delete(environmentId)
    if (removed) {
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
      this.flushSync()
    } finally {
      this.writer?.close()
    }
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
      void writer
        .write(() => this.serialize())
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

  private async loadFromDisk(
    filePath: string,
    generation: number,
    onLoaded?: (environmentIds: readonly string[]) => void
  ): Promise<void> {
    try {
      const raw = await readFile(filePath, 'utf8')
      if (generation !== this.loadGeneration) {
        return
      }
      const loadedEnvIds: string[] = []
      let removedBeforeLoad = false
      for (const [envId, entry] of this.parse(JSON.parse(raw))) {
        if (this.mutatedEnvs.has(envId)) {
          removedBeforeLoad ||= !this.entries.has(envId)
          continue
        }
        this.entries.set(envId, entry)
        loadedEnvIds.push(envId)
      }
      if (removedBeforeLoad) {
        this.scheduleSave()
      }
      if (loadedEnvIds.length > 0) {
        onLoaded?.(loadedEnvIds)
      }
    } catch {
      // A missing or unreadable file starts empty.
    }
  }

  private serialize(): string {
    return JSON.stringify({ version: this.version, servers: Object.fromEntries(this.entries) })
  }
}
