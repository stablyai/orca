import {
  noteWslDistroLaunched,
  readConfirmedRunningWslDistros,
  WSL_STOP_SETTLE_MS
} from './wsl-background-distro-gate'
import { onWslDistroActSucceeded } from './wsl-distro-act-release'
import { hasDeferredWslWork } from './wsl-distro-deferred-work'
import { onWslDistroLaunchSignal } from './wsl-distro-launch-signal'
import { confirmedWslRunningFloor, wslStopWindowKey as key } from './wsl-distro-stop-window'
import { onConfirmedRunningWslDistros } from './wsl-running-distro-cache'
import { isWslUserActFor, outsideWslUserAct } from './wsl-user-act-scope'

// A local confirmation of a peer's launch must not send the same start back.
let announced = new Set<string>()

export function forwardWslDistroStarts(
  send: (distro: string, kind: 'launch' | 'running') => void
): () => void {
  if (process.platform !== 'win32') {
    return () => {}
  }
  // A user act skips its closing signal once its runner signalled, so either one must pass.
  const stopLaunch = onWslDistroLaunchSignal((distro, fromAct) => {
    if (fromAct || isWslUserActFor(distro) || !announced.has(key(distro))) {
      send(distro, 'launch')
    }
  })
  const stopAct = onWslDistroActSucceeded((distro) => {
    announced.add(key(distro))
    send(distro, 'running')
  })
  const stopList = onConfirmedRunningWslDistros((distros, probeStartedAt) => {
    const previous = announced
    const settled = distros.filter((distro) => probeStartedAt >= confirmedWslRunningFloor(distro))
    announced = new Set(settled.map(key))
    for (const distro of settled) {
      if (!previous.has(key(distro))) {
        send(distro, 'running')
      }
    }
  })
  return () => {
    stopLaunch()
    stopAct()
    stopList()
    announced.clear()
  }
}

export function receiveWslDistroStart(distro: unknown, kind: unknown): void {
  if (process.platform !== 'win32' || typeof distro !== 'string' || !distro.trim()) {
    return
  }
  noteWslDistroLaunched(distro)
  if (kind === 'running') {
    announced.add(key(distro))
    recheckDeferredWslWork(distro)
  }
}

// A peer's clock and stop window cannot prove a start here. A fresh list drains only settled work.
export function recheckDeferredWslWork(distro?: string): void {
  if (process.platform !== 'win32' || !hasDeferredWslWork(distro)) {
    return
  }
  void outsideWslUserAct(async () => {
    const read = () =>
      readConfirmedRunningWslDistros({
        startedAfter: performance.now(),
        bypassFailureBackoff: true
      })
    const first = await read()
    if (first.status === 'unavailable') {
      await read()
    } else if (distro && !first.distros.some((name) => key(name) === key(distro))) {
      // A successful terminal spawn can precede the guest appearing in the running list.
      const retry = setTimeout(() => {
        if (hasDeferredWslWork(distro)) {
          announced.add(key(distro))
          void read()
        }
      }, WSL_STOP_SETTLE_MS)
      retry.unref?.()
    }
  })
}
