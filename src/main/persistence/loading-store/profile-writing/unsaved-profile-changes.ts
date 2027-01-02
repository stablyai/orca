import { WORKSPACE_SESSION_DOMAINS } from '../../workspace-session-domains'

const SESSION_DOMAINS: ReadonlySet<string> = new Set(WORKSPACE_SESSION_DOMAINS)

/** A point to return to when an edit made after it is thrown away. */
type ProfileChangePoint = {
  readonly dirtyDomains: ReadonlySet<string> | null
  readonly generation: number
  readonly sessionGeneration: number
}

/** What memory holds that disk may not: which domains changed, and which edit was last saved. */
export class UnsavedProfileChanges {
  private currentGeneration = 0
  private savedGeneration = -1
  /** The newest edit to a session, except layout commands that save behind their reply. */
  private sessionGeneration = -1
  /** Null once a change could not be tied to domains: the whole document must be saved. */
  private dirty: Set<string> | null = new Set()
  /** Session domains confirmed on disk as of the load or the last save; stale while dirty. */
  private readonly savedSessions = new Set<string>()
  private stateHash: string | null = null
  /** Set by a failed save; any save that reaches the disk clears it. */
  lastSaveFailed = false
  /** Reporting only, never scheduling: monotonic time of the first failure since the last committed save. */
  private failingSince: number | null = null
  private stuckReported = false

  /** Counts edits; a save that captured generation N covers every edit up to N. */
  get generation(): number {
    return this.currentGeneration
  }

  get durableGeneration(): number {
    return this.savedGeneration
  }

  get isDurable(): boolean {
    return this.savedGeneration >= this.currentGeneration
  }

  get dirtyDomains(): ReadonlySet<string> | null {
    return this.dirty
  }

  /** Hash of the complete document last written, when nothing has changed since. */
  get savedStateHash(): string | null {
    return this.stateHash
  }

  markDomains(...domains: readonly string[]): void {
    for (const domain of domains) {
      this.dirty?.add(domain)
    }
  }

  markEverything(): void {
    this.dirty = null
  }

  /** A save took the dirty domains; edits from here on belong to the next one. */
  clearDomains(): void {
    this.dirty = new Set()
  }

  /** A save that took these domains failed, so the next one must carry them again. */
  returnDomains(domains: ReadonlySet<string> | null): void {
    if (domains === null) {
      this.dirty = null
      return
    }
    this.markDomains(...domains)
  }

  recordEdit(): void {
    this.currentGeneration += 1
  }

  /** Records an edit to these domains; without them, any domain may have changed. */
  recordEditTo(domains?: readonly string[] | ReadonlySet<string> | null): void {
    this.recordEdit()
    if (domains && ![...domains].some((domain) => SESSION_DOMAINS.has(domain))) {
      return
    }
    this.sessionGeneration = Math.max(this.sessionGeneration, this.currentGeneration)
  }

  point(): ProfileChangePoint {
    return {
      dirtyDomains: this.dirty && new Set(this.dirty),
      generation: this.currentGeneration,
      sessionGeneration: this.sessionGeneration
    }
  }

  rewind(point: ProfileChangePoint): void {
    this.dirty = point.dirtyDomains && new Set(point.dirtyDomains)
    this.currentGeneration = point.generation
    this.sessionGeneration = point.sessionGeneration
  }

  /** Records a failed save; returns true once per stuck episode once failures span thresholdMs. */
  recordSaveFailure(now: number, thresholdMs: number): boolean {
    if (this.failingSince === null) {
      this.failingSince = now
      return false
    }
    if (this.stuckReported || now - this.failingSince < thresholdMs) {
      return false
    }
    this.stuckReported = true
    return true
  }

  /** Records a committed save; null domains mean the complete document. */
  recordSaved(generation: number, domains: Iterable<string> | null): void {
    this.lastSaveFailed = false
    this.failingSince = null
    this.stuckReported = false
    this.savedGeneration = Math.max(this.savedGeneration, generation)
    this.recordSavedSessions(domains ?? SESSION_DOMAINS)
  }

  recordSavedSessions(domains: Iterable<string>): void {
    for (const domain of domains) {
      if (SESSION_DOMAINS.has(domain)) {
        this.savedSessions.add(domain)
      }
    }
  }

  recordSavedStateHash(hash: string | null): void {
    this.stateHash = hash
  }

  /** Whether disk holds this session domain as memory does, whatever else is unsaved. */
  isSessionDomainDurable(domain: string): boolean {
    return (
      this.isDurable ||
      (this.dirty !== null && !this.dirty.has(domain) && this.savedSessions.has(domain))
    )
  }

  /** Whether disk holds this domain's terminal bindings; save-behind layout edits never change them. */
  areSessionBindingsDurable(domain: string): boolean {
    return (
      this.isSessionDomainDurable(domain) ||
      (this.savedSessions.has(domain) && this.savedGeneration >= this.sessionGeneration)
    )
  }
}
