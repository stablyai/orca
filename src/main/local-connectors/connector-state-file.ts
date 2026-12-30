import { randomUUID } from 'node:crypto'
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { dirname } from 'node:path'
import { isFileMissing } from '#shared/errors/errno-code'

/** What a chat app on this computer keeps in one file, written a moment after it changed. */
export class ConnectorStateFile {
  /** Nothing is written until a load succeeds, so an unreadable file is never overwritten. */
  loaded = false
  private loading: Promise<void> | null = null
  private dirty = false
  private closed = false
  private timer: ReturnType<typeof setTimeout> | null = null
  private writes: Promise<void> = Promise.resolve()
  private lastWriteError: unknown = null

  constructor(
    private readonly options: {
      path: string
      tag: string
      debounceMs: number
      /** Takes over what the file says, or says why it cannot; the file is then set aside. */
      read: (raw: string) => 'ok' | 'corrupt' | 'newer'
      serialize: () => string
    }
  ) {}

  /** One at a time: a second read would bring back what was forgotten since the first. */
  load(): Promise<void> {
    if (this.loaded) {
      return Promise.resolve()
    }
    this.loading ??= this.loadOnce().finally(() => (this.loading = null))
    return this.loading
  }

  private async loadOnce(): Promise<void> {
    const { path, tag, read } = this.options
    let raw: string | null = null
    try {
      raw = await readFile(path, 'utf8')
    } catch (error) {
      if (!isFileMissing(error)) {
        console.warn(`[${tag}] Failed to read state file; keeping it untouched:`, error)
        return
      }
    }
    const result = raw === null ? 'ok' : read(raw)
    if (result !== 'ok') {
      await rename(path, `${path}.${result}.bak`)
    }
    this.loaded = true
    if (this.dirty) {
      this.changed()
    }
  }

  /** Debounced: a busy group delivers every message, and each one would rewrite the file. */
  changed(): void {
    if (this.closed) {
      return
    }
    this.dirty = true
    if (this.timer || !this.loaded) {
      return
    }
    this.timer = setTimeout(() => {
      this.timer = null
      this.write()
    }, this.options.debounceMs)
    this.timer.unref?.()
  }

  async flush(options?: { throwOnError?: boolean }): Promise<void> {
    if (this.timer) {
      clearTimeout(this.timer)
      this.timer = null
    }
    if (options?.throwOnError && !this.loaded) {
      throw new Error(`the ${this.options.tag} state file is not loaded`)
    }
    if (this.dirty && this.loaded) {
      this.write()
    }
    await this.writes
    if (options?.throwOnError && this.lastWriteError !== null) {
      throw this.lastWriteError
    }
  }

  /** Writes what still waits, then stops persisting. */
  close(): void {
    void this.flush()
    this.closed = true
  }

  /** Register a pending change now, then stage, write and publish it in queue order. */
  commitSnapshot(
    save: (previous: Promise<void>, write: (payload: string) => Promise<void>) => Promise<void>
  ): Promise<void> {
    const result = save(this.writes, async (payload) => {
      if (!this.loaded || this.closed) {
        throw new Error(`the ${this.options.tag} state file is unavailable`)
      }
      await writeStateFile(this.options.path, payload)
    })
    this.writes = result.catch(() => {})
    return result
  }

  private write(): void {
    this.writes = this.writes
      .then(async () => {
        if (this.dirty) {
          this.dirty = false
          await writeStateFile(this.options.path, this.options.serialize())
          this.lastWriteError = null
        }
      })
      .catch((error) => {
        this.dirty = true
        this.lastWriteError = error
        console.warn(`[${this.options.tag}] Failed to persist state file:`, error)
      })
  }
}

async function writeStateFile(filePath: string, payload: string): Promise<void> {
  await mkdir(dirname(filePath), { recursive: true, mode: 0o700 })
  const tmpPath = `${filePath}.${process.pid}.${randomUUID()}.tmp`
  try {
    await writeFile(tmpPath, payload, { encoding: 'utf8', mode: 0o600 })
    await rename(tmpPath, filePath)
  } catch (error) {
    await rm(tmpPath, { force: true }).catch(() => undefined)
    throw error
  }
}
