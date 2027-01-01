import { mkdir } from 'node:fs/promises'
import { dirname } from 'node:path'
import { errnoCodeOrUnknown } from '#shared/errors/errno-code'
import { isDefinitiveAbsence } from '../../shared/errors/definitive-filesystem-absence'
import type { GoogleSetupRun } from '../../shared/google/google-setup-run'
import { CoalescingFileWriter } from '../filesystem/coalescing-file-writer'
import {
  durableWriteTempPath,
  removeStaleDurableWriteTempFiles,
  writeFileDurableIfCurrent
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
  googleSetupFileVersion,
  parseGoogleSetupRunsText,
  sameGoogleSetupFile,
  type GoogleSetupProfile,
  type UnsupportedRuns
} from './google-setup-run-file-codec'

type Runs = GoogleSetupRunMap
type Decision = { saved?: boolean; batch: { rejected?: boolean } }
type Snapshot = { runs: Runs; decisions: Map<string, Decision> }

const READ_RETRY_COOLDOWN_MS = 5_000
const READ_ERROR = 'Could not read Google setup. The saved setup on the host may need repair.'

export class GoogleSetupRunFile {
  private readonly read = createGoogleSetupRunReader()
  private runs: Runs | null = null
  private unsupported?: UnsupportedRuns
  private loading: Promise<void> | null = null
  private readFailedAt: number | null = null
  // Listeners waiting for the first successful load (cold start or recovery after a transient read failure).
  readonly initialListeners = new Map<(run: GoogleSetupRun) => void, 'on-load' | 'load-only'>()
  private readonly removals = new Set<string>()
  private readonly changed = new Set<string>()
  private readonly deliveries = new Set<Promise<void>>()
  private staleTempsSwept?: Promise<void>
  private pending: Runs | undefined
  private durable: Runs | undefined
  private writing: Runs | undefined
  private readonly decisions = new Map<string, Decision>()
  private readonly writer = new CoalescingFileWriter<Snapshot | null>((snapshot) =>
    snapshot ? this.commit(snapshot) : Promise.resolve(true)
  )

  constructor(
    private readonly path: () => string,
    private readonly readSync: () => string,
    private readonly notify: (run: GoogleSetupRun) => void,
    private readonly now: () => number = () => Date.now()
  ) {}

  readonly isLoaded = (): boolean => this.runs !== null
  readonly unsupportedPages = () => this.unsupported?.pages

  private accept(profile: GoogleSetupProfile): void {
    const previouslyUnsupported = this.unsupported?.ids
    this.runs = profile.runs
    this.unsupported = profile.unsupported
    this.durable = undefined
    this.readFailedAt = this.unsupported ? this.now() : null
    this.pruneRemoved()
    this.replayInitialListeners(previouslyUnsupported)
    previouslyUnsupported?.forEach((id) => {
      const recovered = this.runs?.[id]
      if (recovered) {
        this.announce(recovered)
      }
    })
  }

  private checkBot(botId: string): void {
    if (this.unsupported?.ids.has(botId)) {
      throw new Error(READ_ERROR)
    }
  }

  private replayInitialListeners(recovered?: ReadonlySet<string>): void {
    const saved = this.initialListeners.size ? this.list() : []
    for (const [notify, replay] of this.initialListeners) {
      this.initialListeners.delete(notify)
      for (const run of saved) {
        if (replay === 'load-only' || !recovered?.has(run.botId)) {
          this.announce(run, notify)
        }
      }
    }
  }

  private handleReadError(error: unknown): void {
    if (!isDefinitiveAbsence(error)) {
      console.warn('[bots] could not read Google setup runs', errnoCodeOrUnknown(error))
      this.readFailedAt = this.now()
      return
    }
    this.readFailedAt = null
    this.unsupported = undefined
    this.initialListeners.clear()
    this.runs ??= {}
  }

  all(view?: 'saved'): Runs {
    // An unreadable profile must stay retryable and never be overwritten as empty.
    if (!this.runs && this.readFailedAt === null) {
      try {
        this.accept(parseGoogleSetupRunsText(this.readSync()))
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
  async load(botId?: string): Promise<void> {
    if (!this.runs || (this.unsupported && !this.pending && !this.writer.pending)) {
      this.loading ??= this.loadFile().finally(() => {
        this.loading = null
      })
      await this.loading
    }
    if (botId) {
      this.checkBot(botId)
      if (this.decisions.has(botId)) {
        await this.requireSaved(botId)
      }
    }
  }

  private async loadFile(): Promise<void> {
    const previous = this.runs
    const profile = await this.read(this.path(), previous ? this.unsupported : undefined).catch(
      (error: unknown) => {
        if (this.runs === previous) {
          this.runs = null
          this.durable = undefined
          this.handleReadError(error)
        }
        return null
      }
    )
    // A synchronous load or a new save took precedence while this read was in flight.
    if (profile && this.runs === previous) {
      this.accept(profile)
      activeGoogleSetupRunsOf(profile.runs)
    } else if (this.unsupported || !this.runs) {
      this.readFailedAt = this.now()
    }
    if (!this.runs) {
      throw new Error(READ_ERROR)
    }
  }

  /** Loads saved runs for passive callers, throttling retries after a read failure. Never throws. */
  async tryLoad(): Promise<boolean> {
    if (this.runs && !this.unsupported) {
      return true
    }
    const elapsed = this.readFailedAt === null ? Infinity : this.now() - this.readFailedAt
    if (!this.loading && elapsed >= 0 && elapsed < READ_RETRY_COOLDOWN_MS) {
      return false
    }
    try {
      await this.load()
      return this.isLoaded()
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
    if (!this.unsupported) {
      this.pruneRemoved()
    }
    await this.load().catch(() => this.load())
    this.pruneRemoved()
    // A first write could still add this bot. Don't wait on another bot's failed save.
    if (this.writing?.[botId] || this.durable?.[botId] || this.unsupported?.ids.has(botId)) {
      await this.saveRemoval(botId).catch(async () => {
        await this.load()
        await this.saveRemoval(botId)
      })
    }
  }

  private async saveRemoval(botId: string): Promise<void> {
    if (this.unsupported?.ids.has(botId)) {
      if (!this.unsupported.pages || !this.runs) {
        throw new Error(READ_ERROR)
      }
      this.save(this.runs)
    }
    await this.requireSaved()
    this.checkBot(botId)
  }

  private pruneRemoved(): void {
    if (!this.runs || !this.removals.size) {
      return
    }
    let kept: Runs | undefined
    for (const id of this.removals) {
      if (this.unsupported?.ids.has(id)) {
        continue
      }
      this.removals.delete(id)
      if (this.runs[id]) {
        kept ??= { ...this.runs }
        delete kept[id]
      }
    }
    if (kept) {
      this.save(kept)
    }
  }

  /** The owner and the bot must never see a successful mutation that would vanish on restart. */
  async requireSaved(botId?: string): Promise<void> {
    const decision = botId ? this.decisions.get(botId) : undefined
    if (botId && !decision && this.runs && this.runs[botId] === this.durable?.[botId]) {
      return
    }
    this.flush()
    if (!(await this.writer.landed()) || decision?.batch.rejected || !this.runs) {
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
    if (options.decision) {
      this.checkBot(options.decision)
      // Later actions on the same bot depend on every decision still being saved.
      const batch = this.decisions.get(options.decision)?.batch ?? {}
      this.decisions.set(options.decision, { batch })
    }
    this.durable ??= this.runs
    this.runs = runs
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
    const unsupported = this.unsupported
    const removed =
      unsupported?.pages && this.removals.size
        ? new Set([...this.removals].filter((id) => unsupported.ids.has(id)))
        : undefined
    const saved = (!removed?.size && runs === this.durable) || (await this.write(runs, removed))
    this.writing = undefined
    if (saved === 'changed') {
      // A repair replaced the partial profile. Retry removals against it, never a stale snapshot.
      for (const id of Object.keys(this.durable ?? {})) {
        if (!this.runs?.[id]) {
          this.removals.add(id)
        }
      }
      for (const decision of this.decisions.values()) {
        decision.batch.rejected = true
      }
      this.decisions.clear()
      this.changed.clear()
      this.writer.save(null)
      this.pending = undefined
      this.durable = undefined
      // Keep the unsupported IDs until the next read can announce any repaired runs.
      this.runs = null
      this.readFailedAt = this.now()
      return false
    }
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
    // Keep the deleted setup's page private until its removal is durable.
    if (removed?.size && unsupported?.pages) {
      for (const id of removed) {
        this.removals.delete(id)
        unsupported.ids.delete(id)
        unsupported.raw?.delete(id)
      }
      unsupported.pages = unsupported.pages.filter(({ botId }) => !removed.has(botId))
      if (!unsupported.ids.size) {
        this.unsupported = undefined
      }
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

  private async write(runs: Runs, removed?: ReadonlySet<string>): Promise<boolean | 'changed'> {
    const target = this.path()
    const dir = dirname(target)
    await (this.staleTempsSwept ??= removeStaleDurableWriteTempFiles(target))
    const write = async (): Promise<boolean | 'changed'> => {
      await mkdir(dir, { recursive: true })
      const temp = durableWriteTempPath(target)
      const unsupported = this.unsupported
      let published: string | undefined
      const saved = await writeFileDurableIfCurrent(
        temp,
        target,
        encodeGoogleSetupRuns(runs, unsupported, removed),
        async () => {
          if (!unsupported) {
            return true
          }
          published = (await googleSetupFileVersion(temp)).identity
          return sameGoogleSetupFile(target, unsupported)
        },
        0o600
      )
      if (saved && unsupported) {
        // A rename changes ctime. Only adopt the new one for the file we just wrote.
        const version = await googleSetupFileVersion(target).catch(() => undefined)
        if (version && version.identity === published) {
          unsupported.version = version
          unsupported.text = undefined
        }
      }
      return saved || 'changed'
    }
    try {
      return await write().catch(async (error: unknown) => {
        if (process.platform !== 'win32' || !isPermissionError(error)) {
          throw error
        }
        await grantDirAclAsync(dir)
        return write()
      })
    } catch (error) {
      console.warn('[bots] could not save Google setup runs', errnoCodeOrUnknown(error))
      return false
    }
  }
}
