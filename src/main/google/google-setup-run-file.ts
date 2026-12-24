import { mkdir } from 'node:fs/promises'
import { dirname } from 'node:path'
import { errnoCodeOrUnknown } from '../../shared/errors/errno-code'
import { isDefinitiveAbsence } from '../../shared/errors/definitive-filesystem-absence'
import type { GoogleSetupRun } from '../../shared/google/google-setup-run'
import { CoalescingFileWriter } from '../filesystem/coalescing-file-writer'
import {
  durableWriteTempPath,
  removeStaleDurableWriteTempFiles,
  writeFileDurable
} from '../filesystem/durable-file-write'
import { isPermissionError } from '../filesystem/permission-errors'
import { grantDirAclAsync } from '../windows/windows-directory-acl'
import {
  activeGoogleSetupRunsOf,
  EMPTY_GOOGLE_SETUP_RUN_MAP,
  listActiveGoogleSetupRuns,
  type GoogleSetupRunMap
} from './google-setup-active-runs'
import {
  createGoogleSetupRunReader,
  encodeGoogleSetupRuns,
  parseGoogleSetupRunsText
} from './google-setup-run-file-codec'

type Runs = GoogleSetupRunMap
type Decision = { saved?: boolean; batch: { rejected?: boolean } }
type Snapshot = { runs: Runs; decisions: Map<string, Decision> }

const READ_RETRY_COOLDOWN_MS = 5_000

export class GoogleSetupRunFile {
  private readonly read = createGoogleSetupRunReader()
  private runs: Runs | null = null
  private loading: Promise<void> | null = null
  private readFailedAt: number | null = null
  // Listeners waiting for the first successful load (cold start or recovery after a transient read failure).
  readonly initialListeners = new Set<(run: GoogleSetupRun) => void>()
  private readonly removals = new Set<string>()
  private readonly changed = new Set<string>()
  private readonly deliveries = new Set<Promise<void>>()
  private staleTempsSwept?: Promise<void>
  private pending: Runs | undefined
  private durable: Runs | undefined
  private writing: Runs | undefined
  private readonly decisions = new Map<string, Decision>()
  private readonly writer = new CoalescingFileWriter<Snapshot>((snapshot) => this.commit(snapshot))

  constructor(
    private readonly path: () => string,
    private readonly readSync: () => string,
    private readonly notify: (run: GoogleSetupRun) => void,
    private readonly now: () => number = () => Date.now()
  ) {}

  readonly isLoaded = (): boolean => this.runs !== null

  private replayInitialListeners(): void {
    const saved = this.initialListeners.size ? this.list() : []
    for (const notify of this.initialListeners) {
      this.initialListeners.delete(notify)
      saved.forEach((run) => this.announce(run, notify))
    }
  }

  private handleReadError(error: unknown): void {
    if (!isDefinitiveAbsence(error)) {
      console.warn('[bots] could not read Google setup runs', errnoCodeOrUnknown(error))
      this.readFailedAt = this.now()
      return
    }
    this.readFailedAt = null
    this.initialListeners.clear()
    this.runs ??= {}
  }

  all(view?: 'saved'): Runs {
    // An unreadable profile must stay retryable and never be overwritten as empty.
    if (!this.runs && this.readFailedAt === null) {
      try {
        this.runs = parseGoogleSetupRunsText(this.readSync())
        this.pruneRemoved()
        this.replayInitialListeners()
      } catch (error) {
        this.handleReadError(error)
      }
    }
    return (view === 'saved' ? this.durable : null) ?? this.runs ?? EMPTY_GOOGLE_SETUP_RUN_MAP
  }

  // An in-flight page change can still land before a queued Stop. Keep every candidate private.
  list(view: 'saved' | 'with-pending' = 'saved'): GoogleSetupRun[] {
    const current = this.all()
    const saved = this.all('saved')
    const runs = Object.values(saved)
    if (current === saved) {
      return runs
    }
    const writing = this.writing === current ? undefined : this.writing
    return view === 'with-pending'
      ? runs.concat(Object.values(writing ?? {}), Object.values(current))
      : runs.filter((run) => current[run.botId])
  }

  listActive(view: 'saved' | 'with-pending' = 'saved'): readonly GoogleSetupRun[] {
    const current = this.all()
    const saved = this.all('saved')
    return listActiveGoogleSetupRuns(view, saved, this.writing, current)
  }

  readonly hasDecision = (botId: string) => this.decisions.has(botId)

  /** Wait only for this bot's decisions. Receipt retries must not block setup reads. */
  load(botId?: string): Promise<void> {
    if (this.runs !== null) {
      return botId && this.decisions.has(botId) ? this.requireSaved(botId) : Promise.resolve()
    }
    this.loading ??= this.read(this.path(), this.readFailedAt !== null)
      .catch((error: unknown) => {
        if (!this.runs) {
          this.handleReadError(error)
        }
        return null
      })
      .then((runs) => {
        if (runs) {
          this.runs ??= runs
          this.readFailedAt = null
          this.pruneRemoved()
          activeGoogleSetupRunsOf(this.runs)
          this.replayInitialListeners()
        } else if (this.runs) {
          this.removals.clear()
        } else {
          this.loading = null
          this.readFailedAt = this.now()
          throw new Error(
            'Could not read Google setup. The saved setup on the host may need repair.'
          )
        }
      })
    return this.loading
  }

  /** Loads saved runs for passive callers, throttling retries after a read failure. Never throws. */
  async tryLoad(): Promise<boolean> {
    if (this.runs !== null) {
      return true
    }
    const elapsed = this.readFailedAt === null ? Infinity : this.now() - this.readFailedAt
    if (!this.loading && elapsed >= 0 && elapsed < READ_RETRY_COOLDOWN_MS) {
      return false
    }
    try {
      await this.load()
      return this.runs !== null
    } catch {
      return false
    }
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
    await this.load().catch(() => this.load())
    // A first write could still add this bot. Don't wait on another bot's failed save.
    if (this.writing?.[botId] || this.durable?.[botId]) {
      await this.requireSaved().catch(() => this.requireSaved())
    }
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
    const done = () => this.deliveries.delete(delivery)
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
    this.writing = runs
    const saved = runs === this.durable || (await this.write(runs))
    this.writing = undefined
    if (!saved) {
      // Reservations can retry. A rejected decision must never silently land after its RPC failed.
      const failed = [...decisions].filter(([, d]) => !d.saved && !d.batch.rejected)
      if (failed.length && this.durable) {
        const restored = { ...(this.pending ?? this.writer.pending?.runs ?? runs) }
        for (const [id, change] of failed) {
          change.batch.rejected = true
          this.decisions.delete(id)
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
    for (const id of this.changed) {
      const run = runs[id]
      const current = this.runs?.[id]
      // A pending delivery receipt must not hide a saved decision while its own write retries.
      if (run && current && !this.decisions.has(id) && (run === current || decisions.has(id))) {
        if (run.revision === current.revision) {
          this.changed.delete(id)
        }
        this.announce(run)
      }
    }
    return true
  }

  private announce(run: GoogleSetupRun, notify = this.notify): void {
    try {
      notify(run)
    } catch (error) {
      console.warn('[bots] could not announce saved Google setup runs', error)
    }
  }

  private async write(runs: Runs): Promise<boolean> {
    const target = this.path()
    const dir = dirname(target)
    await (this.staleTempsSwept ??= removeStaleDurableWriteTempFiles(target))
    const write = async () => {
      await mkdir(dir, { recursive: true })
      await writeFileDurable(
        durableWriteTempPath(target),
        target,
        encodeGoogleSetupRuns(runs),
        0o600
      )
    }
    try {
      await write().catch(async (error: unknown) => {
        if (process.platform !== 'win32' || !isPermissionError(error)) {
          throw error
        }
        await grantDirAclAsync(dir)
        await write()
      })
      return true
    } catch (error) {
      console.warn('[bots] could not save Google setup runs', errnoCodeOrUnknown(error))
      return false
    }
  }
}
