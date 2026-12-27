import type { IPtyProvider } from '../../../providers/pty/provider-contract'
import { getDaemonProvider } from '../../../daemon/providers/lifecycle/daemon-provider-state'
import { getAllDaemonAdapters } from '../../../daemon/providers/lifecycle/daemon-provider-routing'
import { mayUnaskedDaemonRunSessions } from '../../../daemon/providers/routing/daemon-unlisted-session'
import { getDaemonRuntimeDirPath } from '../../../daemon/launch/daemon-launch-paths'
import { beforeDeadline, monotonicNow } from '#shared/concurrency/deadline-settle-notifier'

const UNASKED_DAEMON_CHECK_MS = 2_000

/**
 * Whether a daemon generation the attach never asked may still run the missed pane (#37909): starting
 * a fresh copy then duplicates a live agent. Unproven, slow or failed checks count as may-run.
 */
export async function mayUnaskedDaemonOwnMissedPane(provider: IPtyProvider): Promise<boolean> {
  const daemon = getDaemonProvider()
  // Unlike exit proof, where the in-process provider vouches for exits it saw, a miss answered without the
  // installed daemon asked no generation at all, so every pid record counts, the current protocol's included.
  const asked =
    daemon !== null && daemon === provider
      ? new Set(getAllDaemonAdapters(daemon).map((adapter) => adapter.protocolVersion))
      : new Set<number>()
  try {
    const verdict = await beforeDeadline(
      // The path only: creating the runtime dir here would be sync I/O on the attach path.
      mayUnaskedDaemonRunSessions(getDaemonRuntimeDirPath(), asked, {
        missingDirIsEmpty: true,
        everyProtocol: true
      }),
      monotonicNow() + UNASKED_DAEMON_CHECK_MS
    )
    console.error(`[proof] unasked check: verdict=${String(verdict)} asked=${[...asked].join(',')} installed=${daemon !== null} same=${daemon === provider}`)
    // A passed deadline is not false: it holds.
    return verdict !== false
  } catch (error) {
    console.error('[proof] unasked check threw', String(error))
    return true
  }
}
