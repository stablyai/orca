// Optional per-Dispatch token/cost kill-switch for running workers, off unless a threshold is set.
// Halts via worker-stop, which settles the Dispatch as stopped (never a breaker failure) and does not
// retry it into more spend.

import type { AutomationRunUsage } from '#shared/automations/history/automation-run'
import { MAX_TIMER_DELAY_MS } from '#shared/concurrency/timer-delay'
import type { RunningWorkerDispatchForCutoff } from '../../db/worker-dispatch/running-worker-dispatches-read'

export const DISPATCH_MAX_TOKENS_ENV = 'DISPATCH_MAX_TOKENS'
export const DISPATCH_MAX_COST_USD_ENV = 'DISPATCH_MAX_COST'
export const DISPATCH_USAGE_CUTOFF_POLL_MS_ENV = 'DISPATCH_USAGE_CUTOFF_POLL_MS'

const DEFAULT_POLL_MS = 60_000
// Usage logs are scanned, so a sub-second poll only burns CPU.
const MIN_POLL_MS = 5_000

export type DispatchUsageCutoffConfig = {
  maxTokens: number | null
  maxCostUsd: number | null
  pollMs: number
  enabled: boolean
}

function positiveFiniteNumber(value: string | undefined): number | null {
  if (value === undefined || value.trim() === '') {
    return null
  }
  const parsed = Number(value)
  return Number.isFinite(parsed) && parsed > 0 ? parsed : null
}

/** Off unless DISPATCH_MAX_TOKENS or DISPATCH_MAX_COST holds a positive number. */
export function readDispatchUsageCutoffConfig(
  env: Record<string, string | undefined> = process.env
): DispatchUsageCutoffConfig {
  const maxTokens = positiveFiniteNumber(env[DISPATCH_MAX_TOKENS_ENV])
  const maxCostUsd = positiveFiniteNumber(env[DISPATCH_MAX_COST_USD_ENV])
  const pollMs = positiveFiniteNumber(env[DISPATCH_USAGE_CUTOFF_POLL_MS_ENV]) ?? DEFAULT_POLL_MS
  return {
    maxTokens,
    maxCostUsd,
    pollMs: Math.min(MAX_TIMER_DELAY_MS, Math.max(MIN_POLL_MS, pollMs)),
    enabled: maxTokens !== null || maxCostUsd !== null
  }
}

export type DispatchUsageBreach = 'max_tokens' | 'max_cost'

/** Null when usage is unmeasured or under every set threshold. */
export function dispatchUsageBreach(
  config: DispatchUsageCutoffConfig,
  usage: AutomationRunUsage
): DispatchUsageBreach | null {
  // Unmeasured usage must never stop a worker on a guess.
  if (usage.status !== 'known') {
    return null
  }
  if (
    config.maxTokens !== null &&
    usage.totalTokens !== null &&
    usage.totalTokens > config.maxTokens
  ) {
    return 'max_tokens'
  }
  if (
    config.maxCostUsd !== null &&
    usage.estimatedCostUsd !== null &&
    usage.estimatedCostUsd > config.maxCostUsd
  ) {
    return 'max_cost'
  }
  return null
}

export function usageCutoffStopReason(reason: DispatchUsageBreach): string {
  return `usage_kill_switch:${reason}`
}

/** Null when this host cannot measure the Dispatch. */
export type RunningDispatchUsageRead = (
  dispatch: RunningWorkerDispatchForCutoff,
  measuredAt: number
) => Promise<AutomationRunUsage | null>

export type DispatchUsageCutoffHalt = (
  dispatch: RunningWorkerDispatchForCutoff,
  reason: DispatchUsageBreach,
  usage: AutomationRunUsage
) => void

/** One pass: halt every running local Dispatch that crossed a set threshold. */
export async function runWorkerDispatchUsageCutoffPass(
  listRunning: () => Promise<RunningWorkerDispatchForCutoff[]>,
  config: DispatchUsageCutoffConfig,
  readUsage: RunningDispatchUsageRead,
  halt: DispatchUsageCutoffHalt
): Promise<void> {
  if (!config.enabled) {
    return
  }
  const running = await listRunning()
  // One moment for the whole pass, so the first read's usage scan serves every worker.
  const measuredAt = Date.now()
  for (const dispatch of running) {
    const usage = await readUsage(dispatch, measuredAt).catch(() => null)
    const breach = usage && dispatchUsageBreach(config, usage)
    if (breach) {
      halt(dispatch, breach, usage)
    }
  }
}

/** Arms nothing when no threshold is set. Returns a stop for the timer. */
export function watchWorkerDispatchUsageCutoff(opts: {
  /** Null while there is nothing to watch, e.g. the orchestration database is not open yet. */
  listRunning: () => Promise<RunningWorkerDispatchForCutoff[]> | null
  readUsage: RunningDispatchUsageRead
  halt: DispatchUsageCutoffHalt
  readConfig?: () => DispatchUsageCutoffConfig
}): () => void {
  const readConfig = opts.readConfig ?? readDispatchUsageCutoffConfig
  const initial = readConfig()
  if (!initial.enabled) {
    return () => {}
  }
  let timer: ReturnType<typeof setTimeout> | null = null
  let stopped = false
  const haltUnlessStopped: DispatchUsageCutoffHalt = (dispatch, reason, usage) => {
    if (!stopped) {
      opts.halt(dispatch, reason, usage)
    }
  }
  const arm = (delayMs: number): void => {
    if (stopped) {
      return
    }
    timer = setTimeout(() => {
      timer = null
      const config = readConfig()
      const running = opts.listRunning()
      const pass = running
        ? runWorkerDispatchUsageCutoffPass(() => running, config, opts.readUsage, haltUnlessStopped)
        : Promise.resolve()
      void pass
        .catch((error: unknown) => {
          console.warn('[orchestration] per-dispatch usage cutoff pass failed', error)
        })
        .finally(() => arm(config.pollMs))
    }, delayMs)
    timer.unref?.()
  }
  arm(initial.pollMs)
  return () => {
    stopped = true
    if (timer) {
      clearTimeout(timer)
      timer = null
    }
  }
}
