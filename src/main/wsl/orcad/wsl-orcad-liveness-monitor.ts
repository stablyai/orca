import { wslOrcadVerifyRetryDelayMs } from './wsl-orcad-reconnect-backoff'
import type { WslOrcadConnection } from './wsl-orcad-connection-types'
import type {
  Supervised,
  Trigger,
  WslOrcadLivenessDependencies,
  WslOrcadTimer
} from './wsl-orcad-liveness-state'
import type { WslOrcadWatch } from './wsl-orcad-watch'
import { confirmsRunning } from './wsl-orcad-liveness-evidence'
import { newSupervised } from './wsl-orcad-liveness-state'
import { wslDistroHolderKey } from '../discovery/wsl-distro-holder-record'
import { WslOrcadReconnectBackoff } from './wsl-orcad-reconnect-backoff'

export function getSupervisedConnection(
  entries: Map<string, Supervised>,
  distro: string,
  now: () => number,
  random: WslOrcadLivenessDependencies['random']
): Supervised {
  const key = wslDistroHolderKey(distro)
  const existing = entries.get(key)
  if (existing) {
    return existing
  }
  const entry = newSupervised(distro, key, now(), new WslOrcadReconnectBackoff(random))
  entries.set(key, entry)
  return entry
}

export function refusedStopRunningProbe(
  entry: Supervised,
  readRunning: WslOrcadLivenessDependencies['readRunning'],
  now: () => number,
  current: () => boolean,
  assertNotStopped?: () => void
): () => Promise<boolean> {
  const exitedAt = now()
  const { generation } = entry
  return async () => {
    const running = await readRunning({ distro: entry.distro, exitedAt, probedAfter: now() })
    assertNotStopped?.()
    return entry.generation === generation && current() && confirmsRunning(running, entry.key)
  }
}

export async function armSupervisedRecovery(
  entry: Supervised,
  connection: WslOrcadConnection,
  deps: Pick<WslOrcadLivenessDependencies, 'readIdentity' | 'ensureHolder'>,
  port: {
    now: () => number
    watch: () => Promise<WslOrcadWatch['signal']>
    verify: () => void
    heartbeat: () => void
    mayProbe?: () => Promise<boolean>
  }
): Promise<void> {
  const { generation } = entry
  const current = () => entry.generation === generation
  if ((port.mayProbe && !(await port.mayProbe())) || !current()) {
    return
  }
  const identity = await deps.readIdentity(entry.distro, connection.pid)
  if ((!entry.watch && port.mayProbe && !(await port.mayProbe())) || !current()) {
    return
  }
  entry.expected = {
    distroInstance: identity?.distroInstance ?? null,
    orcad: identity?.orcad ?? null
  }
  entry.state = 'ready'
  entry.verifyStreak = 0
  entry.backoff.noteReady(port.now())
  if (!entry.watch && (await port.watch()) !== 'ready') {
    if (current()) {
      port.verify()
    }
    return
  }
  if ((!port.mayProbe || (await port.mayProbe())) && current()) {
    await ensureHolderQuietly(deps.ensureHolder, entry.distro)
  }
  if (current()) {
    port.heartbeat()
  }
}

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
