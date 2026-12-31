import {
  noteWslDistroLaunched,
  readConfirmedRunningWslDistros,
  WSL_STOP_SETTLE_MS
} from './wsl-background-distro-gate'
import { onWslDistroActSucceeded } from './wsl-distro-act-release'
import { hasDeferredWslWork } from './wsl-distro-deferred-work'
import { onWslDistroLaunchSignal } from './wsl-distro-launch-signal'
import {
  confirmedWslRunningFloor,
  wslDistroMayHaveStoppedAt,
  wslStopWindowKey as key
} from './wsl-distro-stop-window'
import { onConfirmedRunningWslDistros } from './wsl-running-distro-cache'
import { isWslUserActFor, outsideWslUserAct } from './wsl-user-act-scope'

// A local confirmation of a peer's launch must not send the same start back.
// It covers one run: a later stop, or a launch the peer is told of, ends it.
let announcedAt = new Map<string, number>()

function isAnnounced(distro: string): boolean {
  return (announcedAt.get(key(distro)) ?? -Infinity) > wslDistroMayHaveStoppedAt(distro)
}

export function forwardWslDistroStarts(
  send: (distro: string, kind: 'launch' | 'running') => void
): () => void {
  if (process.platform !== 'win32') {
    return () => {}
  }
  // A user act skips its closing signal once its runner signalled, so either one must pass.
  const stopLaunch = onWslDistroLaunchSignal((distro, fromAct) => {
    if (fromAct || isWslUserActFor(distro) || !isAnnounced(distro)) {
      announcedAt.delete(key(distro))
      send(distro, 'launch')
    }
  })
  const stopAct = onWslDistroActSucceeded((distro) => {
    announcedAt.set(key(distro), performance.now())
    send(distro, 'running')
  })
  const stopList = onConfirmedRunningWslDistros((distros, probeStartedAt) => {
    const settled = distros.filter((distro) => probeStartedAt >= confirmedWslRunningFloor(distro))
    const unannounced = settled.filter((distro) => !isAnnounced(distro))
    announcedAt = new Map(settled.map((distro) => [key(distro), probeStartedAt]))
    for (const distro of unannounced) {
      send(distro, 'running')
    }
  })
  return () => {
    stopLaunch()
    stopAct()
    stopList()
    announcedAt.clear()
  }
}

export function receiveWslDistroStart(distro: unknown, kind: unknown): void {
  if (process.platform !== 'win32' || typeof distro !== 'string' || !distro.trim()) {
    return
  }
  noteWslDistroLaunched(distro)
  if (kind === 'running') {
    announcedAt.set(key(distro), performance.now())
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
    let list = await read()
    if (list.status === 'unavailable') {
      list = await read()
    }
    if (
      distro &&
      list.status === 'confirmed' &&
      !list.distros.some((name) => key(name) === key(distro))
    ) {
      // A successful terminal spawn can precede the guest appearing in the running list.
      const retry = setTimeout(() => {
        if (hasDeferredWslWork(distro)) {
          announcedAt.set(key(distro), performance.now())
          void read()
        }
      }, WSL_STOP_SETTLE_MS)
      retry.unref?.()
    }
  })
}
