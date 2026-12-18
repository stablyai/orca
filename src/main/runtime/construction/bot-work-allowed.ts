import { isHostShuttingDown, pendingHostQuitVeto } from '../../startup/quit/host-shutdown-state'
import type { TopoRuntimeService } from '../topo-runtime'
import { pendingWindowOwnershipResume } from '../window-ownership/window-ownership-resume'

/** Installer staging can freeze ownership before the host starts a quit attempt. */
export function pendingBotWorkResume(runtime: TopoRuntimeService): Promise<void> | undefined {
  return pendingHostQuitVeto() ?? pendingWindowOwnershipResume(runtime)
}

/** Several recovery steps can hit the same quit fence. Resume once, only on a veto. */
export function botWorkAllowed(
  runtime: TopoRuntimeService,
  retry: () => void | Promise<void>
): () => boolean {
  let waiting = false
  return () => {
    if (waiting || isHostShuttingDown()) {
      return false
    }
    const resume = pendingBotWorkResume(runtime)
    if (!resume) {
      return true
    }
    waiting = true
    void resume
      .then(() => {
        waiting = false
        return retry()
      })
      .catch((error: unknown) => console.warn('[bots] could not resume after canceled quit', error))
    return false
  }
}

// A veto starts a new attempt. The interrupted one must never clear its intent or pending turn.
export function botWorkAttempt(owns: () => boolean, live?: () => boolean): () => boolean {
  let active = true
  return () => {
    if (active) {
      // Both checks can schedule recovery: the database's pending work and this live completion.
      const owned = owns()
      active = (live?.() ?? true) && owned
    }
    return active
  }
}
