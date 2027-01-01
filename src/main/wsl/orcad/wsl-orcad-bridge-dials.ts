/** Where a connection into a distro was still waiting when its client gave up on it. */
import { REMOTE_RUNTIME_CONNECT_TIMEOUT_MS } from '#shared/remote-runtime/remote-runtime-connect-bound'
import type { WslMoveConnectWait } from '#shared/wsl-move/wsl-move-host-drop'
import type { OrcadStdioBridgeDial } from '../../managed-server/lifecycle/stdio-bridge/orcad-stdio-bridge-listener'

// As for the bridge's drops: a failed copy first reads the host's state.
const RECENT_MS = 30_000
// Bridged a moment after its client dialed; a younger one was cancelled, not timed out.
const TIMED_OUT_MS = REMOTE_RUNTIME_CONNECT_TIMEOUT_MS - 2_000

type Dial = { wait: WslMoveConnectWait; startedAt: number }

const unanswered = new Map<string, Set<Dial>>()
/** Per distro, when a dial last closed timed out at each wait. */
const timedOutAt = new Map<string, Map<WslMoveConnectWait, number>>()

function distroKey(distro: string): string {
  return distro.trim().toLowerCase()
}

export function watchWslOrcadBridgeDial(distro: string): OrcadStdioBridgeDial {
  const key = distroKey(distro)
  const dials = unanswered.get(key) ?? new Set<Dial>()
  unanswered.set(key, dials)
  const dial: Dial = { wait: 'bridge_slot', startedAt: performance.now() }
  dials.add(dial)
  return {
    waitFor: (wait) => {
      dial.wait = wait
    },
    answered: () => void dials.delete(dial),
    closed: () => {
      const at = performance.now()
      if (dials.delete(dial) && at - dial.startedAt >= TIMED_OUT_MS) {
        const closed = timedOutAt.get(key) ?? new Map<WslMoveConnectWait, number>()
        timedOutAt.set(key, closed.set(dial.wait, at))
      }
    }
  }
}

/**
 * Ask right after a connect timed out: its bridge may not have seen the socket close yet. Which dial
 * was the caller's isn't known, so dials that waited for different things give no answer.
 */
export function recentWslOrcadConnectWait(distro: string): WslMoveConnectWait | undefined {
  const key = distroKey(distro)
  const now = performance.now()
  const waits = new Set<WslMoveConnectWait>()
  for (const { wait, startedAt } of unanswered.get(key) ?? []) {
    if (now - startedAt >= TIMED_OUT_MS) {
      waits.add(wait)
    }
  }
  for (const [wait, at] of timedOutAt.get(key) ?? []) {
    if (now - at <= RECENT_MS) {
      waits.add(wait)
    }
  }
  const [wait] = waits
  return waits.size === 1 ? wait : undefined
}
