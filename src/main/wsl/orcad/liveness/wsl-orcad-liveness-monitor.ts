import { wslOrcadVerifyRetryDelayMs } from '../connection/wsl-orcad-reconnect-backoff'
import { disarmSupervised } from './wsl-orcad-liveness-state'
import type { WslOrcadConnection } from '../connection/wsl-orcad-connection-types'
import type {
  Supervised,
  Trigger,
  WslOrcadLivenessDependencies,
  WslOrcadTimer
} from './wsl-orcad-liveness-state'
import type { WslOrcadWatch } from '../wsl-orcad-watch'

export function defaultSchedule(delayMs: number, task: () => void): WslOrcadTimer {
  const timer = setTimeout(task, delayMs)
  timer.unref?.()
  return { cancel: () => clearTimeout(timer) }
}

/** `onChange(false)` on a real resume only: subscribing reports the current state at once. */
export function subscribeWake(
  subscribePower: WslOrcadLivenessDependencies['subscribePower'],
  onChange: (suspended: boolean) => void
): () => void {
  let subscribed = false
  const unsubscribe = subscribePower?.({
    onSuspend: () => onChange(true),
    onResume: () => {
      if (subscribed) {
        onChange(false)
      }
    }
  })
  subscribed = true
  return unsubscribe ?? (() => {})
}

/** A backoff wait that `disarm` ends early through `wakeWait`. */
export function cancellableWait(
  entry: Supervised,
  schedule: (delayMs: number, task: () => void) => WslOrcadTimer,
  delayMs: number
): Promise<void> {
  return new Promise<void>((resolve) => {
    entry.wakeWait = resolve
    entry.timer = schedule(delayMs, resolve)
  }).finally(() => {
    entry.timer = null
    entry.wakeWait = null
  })
}

export async function ensureHolderQuietly(
  ensureHolder: WslOrcadLivenessDependencies['ensureHolder'],
  distro: string
): Promise<void> {
  try {
    await ensureHolder?.(distro)
  } catch (error) {
    console.warn(`[wsl] holder re-ensure for ${distro} failed:`, error)
  }
}

/** A held watch that proves the port answers for it; a fresh one probes; a retired listener proves nothing. */
export async function probeOrcadPort(
  entry: Supervised,
  connection: WslOrcadConnection | null,
  attach: (connection: WslOrcadConnection) => Promise<WslOrcadWatch['signal']>
): Promise<WslOrcadWatch['signal']> {
  if (!connection) {
    return 'refused'
  }
  return entry.watch?.proving() ? 'ready' : attach(connection)
}

/** What a liveness tick's running read needs to know about why it runs and what still proves orcad. */
export function livenessRunningTarget(
  entry: Supervised,
  trigger: Trigger
): Parameters<WslOrcadLivenessDependencies['readRunning']>[0] {
  return { distro: entry.distro, trigger, watchProving: entry.watch?.proving() === true }
}

/** While no watch proves orcad (no desktop socket open), a full verify runs this often instead. */
export const WSL_ORCAD_IDLE_VERIFY_MS = 30_000

/** The next liveness tick: the heartbeat while a watch proves orcad, a sooner full verify while none does. */
export function scheduleSupervisedHeartbeat(
  entry: Supervised,
  schedule: (delayMs: number, task: () => void) => WslOrcadTimer,
  now: () => number,
  heartbeatMs: number,
  trigger: (trigger: Trigger) => void
): void {
  entry.timer?.cancel()
  entry.lastBeatMs = now()
  const delayMs = entry.watch?.proving()
    ? heartbeatMs
    : Math.min(heartbeatMs, WSL_ORCAD_IDLE_VERIFY_MS)
  entry.timer = schedule(delayMs, () => {
    entry.timer = null
    // Long-overdue ticks imply process/VM suspension; reverify all evidence.
    const late = now() - entry.lastBeatMs > delayMs * 2
    trigger(late ? { source: 'verify' } : 'heartbeat')
  })
}

/** Holds a new watch unless a later connect superseded this one or already holds one. */
export async function attachSupervisedWatch(
  entry: Supervised,
  openWatch: () => Promise<WslOrcadWatch>,
  onExit: (code: number | null) => void,
  onIdle: () => void = () => {}
): Promise<WslOrcadWatch['signal']> {
  const generation = entry.generation
  const watch = await openWatch()
  if (watch.signal !== 'ready') {
    return watch.signal
  }
  if (entry.generation !== generation || entry.watch) {
    watch.close()
    return 'ready'
  }
  entry.watch = watch
  watch.onExit((code) => {
    if (entry.watch === watch) {
      entry.watch = null
      onExit(code)
    }
  })
  watch.onIdle?.(() => {
    if (entry.watch === watch) {
      onIdle()
    }
  })
  return 'ready'
}

export function scheduleSupervisedVerify(
  entry: Supervised,
  schedule: (delayMs: number, task: () => void) => WslOrcadTimer,
  verify: () => void
): void {
  entry.timer?.cancel()
  const delayMs = wslOrcadVerifyRetryDelayMs(entry.verifyStreak)
  entry.verifyStreak += 1
  entry.timer = schedule(delayMs, () => {
    entry.timer = null
    verify()
  })
}

/**
 * A background arm re-proves its distro runs (a read the terminate killed returns before its stop
 * note); a refusal leaves it without the watch it may have just attached, unless a newer connect
 * (generation) owns that watch by now. False once a newer connect superseded the arm, which then
 * writes nothing more to the entry.
 */
export async function recheckSupervisedArm(
  entry: Supervised,
  recheck: ((distro: string) => Promise<void>) | undefined,
  generation: number
): Promise<boolean> {
  if (entry.generation !== generation) {
    return false
  }
  try {
    await recheck?.(entry.distro)
    return entry.generation === generation
  } catch (error) {
    if (entry.generation === generation) {
      disarmSupervised(entry)
    }
    throw error
  }
}
