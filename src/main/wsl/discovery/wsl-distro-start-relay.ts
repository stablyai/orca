import {
  noteWslDistroLaunched,
  readConfirmedRunningWslDistros,
  wasWslDistroStartedByActSinceLastStop,
  WSL_STOP_SETTLE_MS
} from './wsl-background-distro-gate'
import { onWslTerminalStarted } from './wsl-distro-act-release'
import { hasDeferredWslWork } from './wsl-distro-deferred-work'
import { onWslDistroLaunchSignal } from './wsl-distro-launch-signal'
import { confirmedWslRunningFloor, wslStopWindowKey as key } from './wsl-distro-stop-window'
import { onConfirmedRunningWslDistros } from './wsl-running-distro-cache'
import { isWslUserActFor, outsideWslUserAct } from './wsl-user-act-scope'

// A local confirmation of a peer's launch must not send the same start back.
let announced = new Set<string>()

export function forwardWslDistroStarts(send: (distro: string) => void): () => void {
  if (process.platform !== 'win32') {
    return () => {}
  }
  const launch = (distro: string, probeStartedAt?: number): void => {
    const name = key(distro)
    // A successful act begun after the stop proves a restart even during list settling.
    if (
      (probeStartedAt ?? performance.now()) < confirmedWslRunningFloor(distro) &&
      (probeStartedAt !== undefined || !wasWslDistroStartedByActSinceLastStop(distro))
    ) {
      announced.delete(name)
      return
    }
    announced.add(name)
    send(distro)
  }
  const stopLaunch = onWslDistroLaunchSignal((distro) => {
    if (!announced.has(key(distro)) || isWslUserActFor(distro)) {
      launch(distro)
    }
  })
  const stopTerminal = onWslTerminalStarted(launch)
  const stopList = onConfirmedRunningWslDistros((distros, probeStartedAt) => {
    const previous = announced
    announced = new Set(distros.map(key))
    for (const distro of distros) {
      if (!previous.has(key(distro))) {
        launch(distro, probeStartedAt)
      }
    }
  })
  return () => {
    stopLaunch()
    stopTerminal()
    stopList()
    announced.clear()
  }
}

export function receiveWslDistroStart(distro: unknown): void {
  if (process.platform !== 'win32' || typeof distro !== 'string' || !distro.trim()) {
    return
  }
  announced.add(key(distro))
  noteWslDistroLaunched(distro)
  recheckDeferredWslWork(distro)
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
