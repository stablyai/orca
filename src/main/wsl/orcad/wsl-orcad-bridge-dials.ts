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
const lastTimedOut = new Map<string, { wait: WslMoveConnectWait; at: number }>()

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
        lastTimedOut.set(key, { wait: dial.wait, at })
      }
    }
  }
}

/** Ask right after a connect timed out: its bridge may not have seen the socket close yet. */
export function recentWslOrcadConnectWait(distro: string): WslMoveConnectWait | undefined {
  const key = distroKey(distro)
  const now = performance.now()
  // The youngest is the one that just timed out.
  const timedOut = [...(unanswered.get(key) ?? [])].findLast(
    ({ startedAt }) => now - startedAt >= TIMED_OUT_MS
  )
  if (timedOut) {
    return timedOut.wait
  }
  const last = lastTimedOut.get(key)
  return last && now - last.at <= RECENT_MS ? last.wait : undefined
}
