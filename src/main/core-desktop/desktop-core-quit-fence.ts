import type { DesktopCore } from './desktop-core'
import { awaitPackedRefsLockRelease } from '../git/refs/maintenance/local-repo-ref-maintenance'
import { cancelHistoryGc } from '../pty/history/terminal-history-gc'
import { flushUnsavedCloudSessions } from '../orca-profiles/cloud-session/profile-cloud-session-owner'

export function fenceDesktopCore(core: DesktopCore): void {
  flushUnsavedCloudSessions()
  // Beforeunload may veto; wait for ref locks now but uninstall only after committed quit. isQuitting already blocks new attempts.
  core.repoMaintenanceShutdown = awaitPackedRefsLockRelease()
  // Delay PTY cleanup until scrollback capture; exit events otherwise unmount the renderer callbacks.
  // History GC is idempotent and rescheduled next launch; a vetoed quit costs only a deferred sweep.
  cancelHistoryGc()
}
