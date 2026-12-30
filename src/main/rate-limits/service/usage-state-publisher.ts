import type { RateLimitState } from '#shared/agent-usage/rate-limits/rate-limit-types'
import type { AccountUsageUpdate } from '#shared/agent-usage/rate-limits/rate-limit-usage-updates'
import { AccountUsagePublication } from './account-usage-publication'
import type { InternalRateLimitState } from './service-types'
import type { UsageWindow } from './usage-window'

export type AccountStreamUsage = { rateLimits: RateLimitState; usageRevision: number }

/** Delivers usage changes to the desktop window and to subscribed clients. */
export class UsageStatePublisher {
  private stateListeners = new Set<(state: AccountStreamUsage) => void>()
  private readonly usageRevisionListeners = new Set<() => void>()
  readonly deltas = new AccountUsagePublication()
  deltasEnabled = () => false
  private publicationPending = false
  private publicationInFlight: Promise<void> | null = null
  private usageClaudeGeneration = 0
  private usageCodexGeneration = 0
  private usageMutationRevision = 0
  private lastSwitchState: readonly unknown[] = []

  constructor(
    private readonly deps: {
      window: UsageWindow
      isStopped: () => boolean
      readings: { readonly current: InternalRateLimitState }
      antigravityAccounts: () => unknown
      generations: () => {
        claude: number
        codex: number
        antigravity: number
        muse: number
        devin: number
      }
      readState: () => Promise<AccountStreamUsage>
    }
  ) {}

  /** Moves with every reading, even while deltas are off or publishing has stopped. */
  get revision(): number {
    return this.usageMutationRevision
  }

  onStateChange(listener: (state: AccountStreamUsage) => void): () => void {
    this.stateListeners.add(listener)
    return () => {
      this.stateListeners.delete(listener)
    }
  }

  onUsageRevision(listener: () => void): () => void {
    this.usageRevisionListeners.add(listener)
    return () => this.usageRevisionListeners.delete(listener)
  }

  private bumpUsageRevision(): void {
    this.usageMutationRevision += 1
    if (!this.deps.isStopped()) {
      for (const listener of this.usageRevisionListeners) {
        try {
          listener()
        } catch {}
      }
    }
  }

  push(): void {
    const { readings, antigravityAccounts, isStopped } = this.deps
    const prev = this.lastSwitchState
    const next = [
      readings.current,
      readings.current.claude,
      readings.current.codex,
      antigravityAccounts(),
      readings.current.muse,
      readings.current.devin
    ]
    this.lastSwitchState = next
    // Advance on switchable slot changes or direct cache/roster pushes, not no-change updateState().
    if (
      !prev.length ||
      prev[0] === next[0] ||
      prev[1] !== next[1] ||
      prev[2] !== next[2] ||
      prev[3] !== next[3] ||
      prev[4] !== next[4] ||
      prev[5] !== next[5]
    ) {
      this.bumpUsageRevision()
    }
    if (isStopped()) {
      return
    }
    this.publicationPending = true
    this.schedulePublication()
  }

  publishAccountUsage(update: AccountUsageUpdate, includeLegacyStream = false): void {
    if (update.provider === 'claude' || update.provider === 'codex') {
      this.bumpUsageRevision()
    }
    if (!this.deltasEnabled()) {
      if (includeLegacyStream) {
        this.push()
      }
      return
    }
    if (this.deps.isStopped() || (!this.deps.window.current && !this.deltas.hasListeners)) {
      return
    }
    this.discardStaleUsage()
    this.deltas.queue(update, includeLegacyStream)
    this.schedulePublication()
  }

  flushDesktop(): void {
    this.discardStaleUsage()
    if (!this.deltasEnabled()) {
      this.deltas.clearDesktop()
    } else if (!this.publicationPending) {
      this.deltas.flushDesktop(this.deps.window.current)
    }
  }

  private discardStaleUsage(): void {
    const { generations } = this.deps
    if (
      this.usageClaudeGeneration !== generations().claude ||
      this.usageCodexGeneration !== generations().codex
    ) {
      this.deltas.clear()
      this.usageClaudeGeneration = generations().claude
      this.usageCodexGeneration = generations().codex
    }
  }

  private schedulePublication(): void {
    if (!this.publicationInFlight) {
      this.publicationInFlight = Promise.resolve().then(() => this.publishLatestState())
      void this.publicationInFlight.catch((error: unknown) =>
        console.warn('[rate-limits] Failed to publish usage state', error)
      )
    }
  }

  private async publishLatestState(): Promise<void> {
    const { isStopped, window, generations, readState } = this.deps
    try {
      while (!isStopped() && (this.publicationPending || this.deltas.pending)) {
        this.discardStaleUsage()
        if (!this.publicationPending) {
          if (!this.deltas.pending) {
            break
          }
          if (this.deltasEnabled()) {
            this.deltas.publish(window.current)
          } else {
            this.deltas.clear()
            this.publicationPending = true
          }
          continue
        }
        this.publicationPending = false
        if (
          !this.stateListeners.size &&
          !window.publishState &&
          (!window.current || window.current.isDestroyed())
        ) {
          continue
        }
        const claudeGeneration = generations().claude
        const codexGeneration = generations().codex
        const antigravityGeneration = generations().antigravity
        const museGeneration = generations().muse
        const devinGeneration = generations().devin
        let state: AccountStreamUsage
        try {
          state = await readState()
        } catch (error) {
          if (!isStopped() && (this.publicationPending || this.deltas.pending)) {
            continue
          }
          if (!isStopped()) {
            this.flushDesktop()
          }
          throw error
        }
        if (isStopped()) {
          break
        }
        // Usage-only updates can progress, but account switches invalidate snapshot attribution.
        if (
          claudeGeneration !== generations().claude ||
          codexGeneration !== generations().codex ||
          antigravityGeneration !== generations().antigravity ||
          museGeneration !== generations().muse ||
          devinGeneration !== generations().devin
        ) {
          this.publicationPending = true
          continue
        }
        this.deltas.discardCoveredBySnapshot(state.usageRevision)
        for (const listener of this.stateListeners) {
          try {
            listener(state)
          } catch {
            // One failing listener must not interrupt delivery.
          }
        }
        if (window.publishState) {
          window.publishState(state.rateLimits)
        } else if (window.current && !window.current.isDestroyed()) {
          window.current.webContents.send('rateLimits:update', state.rateLimits)
        }
      }
    } finally {
      this.publicationInFlight = null
    }
  }
}
