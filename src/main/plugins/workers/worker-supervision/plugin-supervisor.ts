// Pure supervision policy adapted from community PR #5801 (gsxdsm); callers own timers and process operations.

export type PluginRunState = 'inactive' | 'running' | 'restarting' | 'errored'

export type PluginExitInfo = {
  crashed: boolean
  /** Never gives up: waits longer after each crash instead of marking errored. */
  alwaysRestart?: boolean
}

export type PluginRestartDecision =
  | { restart: true; delayMs: number; attempt: number }
  | { restart: false; state: PluginRunState }

export type PluginSupervisionConfig = {
  /** Zero disables restarts; the first crash marks errored. */
  maxRestarts: number
  /** Reuse the final delay after exhausting this nonempty schedule. */
  backoffMs: number[]
  /** Only crashes this recent count toward maxRestarts, so a crash loop, not age, marks errored. */
  crashWindowMs: number
}

const DEFAULT_CONFIG: PluginSupervisionConfig = {
  maxRestarts: 3,
  backoffMs: [500, 2000, 5000],
  // Same 5-minute window as VS Code's ExtensionHostCrashTracker.
  crashWindowMs: 5 * 60_000
}

/** Pauses of an always restarted worker, and of its connections; the last one repeats. */
export const ALWAYS_RESTART_BACKOFF_MS = [1_000, 5_000, 15_000, 60_000, 5 * 60_000]
/** Up this long, an always restarted worker counts as healthy and its pauses start over. */
export const ALWAYS_RESTART_HEALTHY_MS = 5 * 60_000

/** `crashes` holds the times of crashes that were followed by a restart. */
type Entry = {
  state: PluginRunState
  crashes: number[]
  runningSince?: number
  restarts?: number
  refusal?: string
}

export class PluginSupervisor {
  private readonly entries = new Map<string, Entry>()
  private readonly config: PluginSupervisionConfig

  constructor(config: Partial<PluginSupervisionConfig> = {}) {
    this.config = { ...DEFAULT_CONFIG, ...config }
    // Empty schedules would produce immediate restart loops.
    if (this.config.maxRestarts < 0) {
      throw new Error('PluginSupervisionConfig.maxRestarts must be >= 0')
    }
    if (this.config.backoffMs.length === 0) {
      throw new Error('PluginSupervisionConfig.backoffMs must be non-empty')
    }
  }

  getState(id: string): PluginRunState {
    return this.entries.get(id)?.state ?? 'inactive'
  }

  restartCount(id: string): number {
    return this.entries.get(id)?.restarts ?? this.entries.get(id)?.crashes.length ?? 0
  }

  /** Fresh activation resets crash history; restarts preserve it. */
  markRunning(id: string, options: { resetRestarts?: boolean } = {}): void {
    const prior = this.entries.get(id)
    this.entries.set(id, {
      state: 'running',
      crashes: options.resetRestarts ? [] : (prior?.crashes ?? []),
      runningSince: performance.now(),
      restarts: options.resetRestarts ? undefined : prior?.restarts
    })
  }

  markExited(id: string, info: PluginExitInfo): PluginRestartDecision {
    if (!info.crashed) {
      this.entries.set(id, { state: 'inactive', crashes: [] })
      return { restart: false, state: 'inactive' }
    }
    const entry = this.entries.get(id)
    if (!entry) {
      return { restart: false, state: 'inactive' }
    }
    const now = Date.now()
    if (info.alwaysRestart) {
      return this.restartAlways(id, entry)
    }
    const crashes = entry.crashes.filter((at) => now - at < this.config.crashWindowMs)
    if (crashes.length >= this.config.maxRestarts) {
      this.entries.set(id, { state: 'errored', crashes })
      return { restart: false, state: 'errored' }
    }
    const idx = Math.min(crashes.length, this.config.backoffMs.length - 1)
    crashes.push(now)
    this.entries.set(id, { state: 'restarting', crashes })
    return { restart: true, delayMs: this.config.backoffMs[idx]!, attempt: crashes.length }
  }

  private restartAlways(id: string, entry: Entry): PluginRestartDecision {
    // Why not the crash window: pauses outgrow it, which would forget the crashes behind them.
    const wasHealthy =
      entry.runningSince !== undefined &&
      performance.now() - entry.runningSince >= ALWAYS_RESTART_HEALTHY_MS
    const restarts = wasHealthy ? 1 : (entry.restarts ?? 0) + 1
    const step = Math.min(restarts, ALWAYS_RESTART_BACKOFF_MS.length) - 1
    this.entries.set(id, { state: 'restarting', crashes: [], restarts })
    return { restart: true, delayMs: ALWAYS_RESTART_BACKOFF_MS[step]!, attempt: restarts }
  }

  /** Orca will not run it as it is: errored until a reset, with the reason. */
  markRefused(id: string, refusal: string): void {
    this.entries.set(id, { state: 'errored', crashes: [], refusal })
  }

  refusal(id: string): string | null {
    return this.entries.get(id)?.refusal ?? null
  }

  reset(id: string): void {
    this.entries.delete(id)
  }
}
