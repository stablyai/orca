import {
  confirmSeededPinnedClaudePtys,
  hasSeededUnconfirmedPinnedClaudePtys
} from '../../../claude-accounts/claude-pinned-pty-registry'
import { DaemonPtyRouter } from '../routing/daemon-pty-router'
import { DegradedDaemonPtyProvider } from '../routing/degraded-daemon-pty-provider'
import type { DaemonProvider } from './daemon-provider-routing'

// Why: drop restored `--account` labels only for sessions every daemon confirmed dead; an unlisted daemon keeps them.
export async function reconcileSeededPinnedClaudePtys(provider: DaemonProvider): Promise<void> {
  if (
    !hasSeededUnconfirmedPinnedClaudePtys() ||
    (provider instanceof DegradedDaemonPtyProvider && provider.isCurrentUnavailable)
  ) {
    return
  }
  try {
    const adapters =
      provider instanceof DaemonPtyRouter || provider instanceof DegradedDaemonPtyProvider
        ? provider.getAllAdapters()
        : [provider]
    const results = await Promise.allSettled(adapters.map((entry) => entry.listSessions()))
    if (results.some((result) => result.status === 'rejected')) {
      return
    }
    confirmSeededPinnedClaudePtys(
      results.flatMap((result) =>
        result.status === 'fulfilled' ? result.value.map((session) => session.sessionId) : []
      )
    )
  } catch (error) {
    console.warn('[daemon] Failed to reconcile restored pinned Claude PTYs:', error)
  }
}
