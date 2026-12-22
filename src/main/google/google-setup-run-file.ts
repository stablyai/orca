import { mkdir, readFile } from 'node:fs/promises'
import { dirname } from 'node:path'
import { setImmediate as yieldToHost } from 'node:timers/promises'
import { z } from 'zod'
import { isDefinitiveAbsence } from '../../shared/errors/definitive-filesystem-absence'
import { lazyZodSchema } from '../../shared/schema/lazy-zod-schema'
import { GoogleSetupRunSchema, type GoogleSetupRun } from '../../shared/google/google-setup-run'
import { CoalescingFileWriter } from '../filesystem/coalescing-file-writer'
import {
  durableWriteTempPath,
  removeStaleDurableWriteTempFiles,
  writeFileDurable
} from '../filesystem/durable-file-write'
import { isPermissionError } from '../filesystem/permission-errors'
import { grantDirAclAsync } from '../windows/windows-directory-acl'

const FileSchema = lazyZodSchema(() =>
  z.object({ runs: z.record(z.string(), GoogleSetupRunSchema).default({}) })
)

type Runs = Record<string, GoogleSetupRun>
type Decision = { saved?: boolean; batch: { rejected?: boolean } }
type Snapshot = { runs: Runs; decisions: Map<string, Decision> }

// Large profiles are parsed and validated one bot at a time, yielding between token batches.
async function readLargeGoogleSetupRuns(text: string): Promise<Runs> {
  const { FlexAssembler, objectRule } = await import('stream-json/core/utils/flex-assembler.js')
  const { createJsonTokenReader } = await import('../../shared/json-stream/json-token-reader')
  const runs: Runs = Object.create(null)
  const assembler = new FlexAssembler<{ runs?: unknown }>({
    objectRules: [
      objectRule<Runs>({
        filter: (path) => path.length === 1 && path[0] === 'runs',
        create: () => runs,
        add: (target, id, value) => {
          target[id] = GoogleSetupRunSchema.parse(value)
        }
      })
    ]
  })
  const reader = createJsonTokenReader((token) => assembler.consume(token))
  const chunk = 8 * 1024
  for (let offset = 0; offset < text.length; offset += chunk) {
    reader.write(text.slice(offset, offset + chunk))
    await yieldToHost()
  }
  reader.end()
  return assembler.current?.runs === runs ? runs : FileSchema.parse(assembler.current).runs
}

function* encodeRuns(runs: Runs): Generator<string> {
  const parts = ['{"runs":{']
  let length = 0
  let comma = ''
  for (const botId of Object.keys(runs)) {
    const entry = `${comma}${JSON.stringify(botId)}:${JSON.stringify(runs[botId])}`
    parts.push(entry)
    comma = ','
    length += entry.length
    if (length >= 64 * 1024) {
      yield parts.join('')
      parts.length = 0
      length = 0
    }
  }
  yield `${parts.join('')}}}\n`
}

export class GoogleSetupRunFile {
  private runs: Runs | null = null
  private loading: Promise<void> | null = null
  private readFailed = false
  private readonly listeners = new Set<(run: GoogleSetupRun) => void>()
  private readonly removals = new Set<string>()
  private readonly changed = new Set<string>()
  private readonly deliveries = new Set<Promise<void>>()
  private staleTempsSwept = false
  private pending: Runs | undefined
  private durable: Runs | undefined
  private readonly decisions = new Map<string, Decision>()
  private readonly writer = new CoalescingFileWriter<Snapshot>((snapshot) => this.commit(snapshot))

  constructor(
    private readonly path: () => string,
    private readonly readSync: () => string
  ) {}

  private handleReadError(error: unknown): void {
    if (error instanceof SyntaxError || error instanceof z.ZodError) {
      console.warn('[bots] invalid Google setup runs file')
    } else if (!isDefinitiveAbsence(error)) {
      this.readFailed = true
      return
    }
    this.runs ??= {}
  }

  all(): Runs {
    // An unreadable profile must stay retryable and never be overwritten as empty.
    if (!this.runs && !this.readFailed) {
      try {
        this.runs = FileSchema.parse(JSON.parse(this.readSync())).runs
        this.pruneRemoved()
      } catch (error) {
        this.handleReadError(error)
      }
    }
    return this.runs ?? {}
  }

  /** Wait only for this bot's decisions. Receipt retries must not block setup reads. */
  load(botId?: string): Promise<void> {
    if (this.runs !== null) {
      return botId && this.decisions.has(botId) ? this.requireSaved(botId) : Promise.resolve()
    }
    this.loading ??= readFile(this.path(), 'utf-8')
      .then((text) =>
        text.length > 64 * 1024
          ? readLargeGoogleSetupRuns(text)
          : FileSchema.parse(JSON.parse(text)).runs
      )
      .then(
        (runs) => {
          this.runs ??= runs
          this.pruneRemoved()
        },
        (error: unknown) => {
          this.handleReadError(error)
          if (!this.runs) {
            this.loading = null
            throw error
          }
          this.removals.clear()
        }
      )
    return this.loading
  }

  // A deleted bot stays gone through write retries and the next successful read.
  async forget(botId: string): Promise<void> {
    this.removals.add(botId)
    this.changed.delete(botId)
    const pending = this.decisions.get(botId)
    if (pending) {
      pending.batch.rejected = true
      this.decisions.delete(botId)
    }
    this.pruneRemoved()
    await this.load()
    // The first write can still add this bot even when both maps show it absent.
    await this.requireSaved()
  }

  private pruneRemoved(): void {
    if (!this.runs || !this.removals.size) {
      return
    }
    let kept: Runs | undefined
    for (const id of this.removals) {
      if (this.runs[id]) {
        kept ??= { ...this.runs }
        delete kept[id]
      }
    }
    this.removals.clear()
    if (kept) {
      this.save(kept)
    }
  }

  /** The owner and the bot must never see a successful mutation that would vanish on restart. */
  async requireSaved(botId?: string): Promise<void> {
    const decision = botId ? this.decisions.get(botId) : undefined
    if (botId && !decision && this.runs?.[botId] === this.durable?.[botId]) {
      return
    }
    this.flush()
    if (!(await this.writer.landed()) || decision?.batch.rejected) {
      throw new Error('Could not save Google setup. Try again.')
    }
  }

  trackDelivery(delivery: Promise<void>): void {
    this.deliveries.add(delivery)
    const done = (): void => {
      this.deliveries.delete(delivery)
    }
    void delivery.then(done, done)
  }

  /** A card already in the journal can still queue a receipt. */
  async settled(): Promise<void> {
    while (this.deliveries.size > 0) {
      await Promise.allSettled(this.deliveries)
    }
    this.flush()
    await this.writer.settled()
  }

  /** Called after every change, with the run as saved. */
  onChange(listener: (run: GoogleSetupRun) => void): () => void {
    this.listeners.add(listener)
    return () => this.listeners.delete(listener)
  }

  // An owner answer and the next card reservation are one recoverable transition.
  save(runs: Runs, options: { decision?: string; notify?: string } = {}): void {
    if (!this.runs) {
      throw new Error('Cannot save Google setup before loading its runs.')
    }
    this.durable ??= this.runs
    this.runs = runs
    if (options.decision) {
      // Later actions on the same bot depend on every decision still being saved.
      const batch = this.decisions.get(options.decision)?.batch ?? {}
      this.decisions.set(options.decision, { batch })
    }
    if (options.notify) {
      this.changed.add(options.notify)
    }
    if (!this.pending) {
      queueMicrotask(() => this.flush())
    }
    this.pending = runs
  }

  private flush(): void {
    if (this.pending) {
      this.writer.save({ runs: this.pending, decisions: new Map(this.decisions) })
      this.pending = undefined
    }
  }

  private async commit({ runs, decisions }: Snapshot): Promise<boolean> {
    if (runs !== this.durable && !(await this.write(runs))) {
      // Reservations can retry. A rejected decision must never silently land after its RPC failed.
      const ids = [...decisions]
        .filter(([, change]) => !change.saved && !change.batch.rejected)
        .map(([id]) => id)
      if (ids.length && this.durable) {
        const restored = { ...(this.pending ?? this.writer.pending?.runs ?? runs) }
        for (const id of ids) {
          const current = this.decisions.get(id)
          if (current) {
            current.batch.rejected = true
            this.decisions.delete(id)
          }
          if (this.durable[id]) {
            restored[id] = this.durable[id]
          } else {
            delete restored[id]
            this.changed.delete(id)
          }
        }
        const idsLeft = Object.keys(restored)
        const changed =
          idsLeft.length !== Object.keys(this.durable).length ||
          idsLeft.some((id) => restored[id] !== this.durable?.[id])
        this.pending = changed || this.decisions.size ? restored : this.durable
        this.runs = this.pending
        this.flush()
      }
      return false
    }
    this.durable = runs
    for (const [id, change] of decisions) {
      change.saved = true
      if (this.decisions.get(id) === change) {
        this.decisions.delete(id)
      }
    }
    try {
      this.publish(runs)
    } catch (error) {
      console.warn('[bots] could not announce saved Google setup runs', error)
    }
    return true
  }

  private publish(runs: Runs): void {
    for (const id of this.changed) {
      const run = runs[id]
      if (run && run === this.runs?.[id]) {
        this.changed.delete(id)
        this.listeners.forEach((listener) => listener(run))
      }
    }
  }

  private async write(runs: Runs): Promise<boolean> {
    const target = this.path()
    const dir = dirname(target)
    if (!this.staleTempsSwept) {
      this.staleTempsSwept = true
      await removeStaleDurableWriteTempFiles(target)
    }
    for (let attempt = 0; attempt < 2; attempt += 1) {
      try {
        await mkdir(dir, { recursive: true })
        await writeFileDurable(durableWriteTempPath(target), target, encodeRuns(runs), 0o600)
        break
      } catch (error) {
        if (attempt > 0 || process.platform !== 'win32' || !isPermissionError(error)) {
          console.warn('[bots] could not save Google setup runs', error)
          return false
        }
        try {
          // Chromium can reset inherited userData ACLs after startup; repair the parent and retry once.
          await grantDirAclAsync(dir)
        } catch {
          console.warn('[bots] could not save Google setup runs', error)
          return false
        }
      }
    }
    return true
  }
}
