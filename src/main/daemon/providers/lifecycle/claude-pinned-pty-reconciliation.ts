import {
  confirmSeededPinnedClaudePtys,
  hasSeededUnconfirmedPinnedClaudePtys
} from '../../../claude-accounts/claude-pinned-pty-registry'
import { DegradedDaemonPtyProvider } from '../routing/degraded-daemon-pty-provider'
import { mayUnaskedDaemonRunSessions } from '../routing/daemon-unlisted-session'
import { getAllDaemonAdapters, type DaemonProvider } from './daemon-provider-routing'
import { askedDaemonProtocols } from './daemon-provider-state'

// Why: drop restored `--account` labels only for sessions every daemon confirmed dead; an unlisted daemon keeps them.
export async function reconcileSeededPinnedClaudePtys(
  provider: DaemonProvider,
  runtimeDir: string
): Promise<void> {
  if (
    !hasSeededUnconfirmedPinnedClaudePtys() ||
    (provider instanceof DegradedDaemonPtyProvider && provider.isCurrentUnavailable)
  ) {
    return
  }
  try {
    if (await mayUnaskedDaemonRunSessions(runtimeDir, askedDaemonProtocols(provider))) {
      return
    }
    const results = await Promise.allSettled(
      getAllDaemonAdapters(provider).map((entry) => entry.listSessions())
    )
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
