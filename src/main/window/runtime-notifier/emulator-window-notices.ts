import type { RuntimeNotifier } from '../../runtime/client/events/runtime-notifier-contract'
import type { createRuntimeNotifierTargets } from './runtime-notifier-targets'

/** Emulator notices go to the window that owns the worktree. */
export function emulatorWindowNotices(
  targets: Pick<ReturnType<typeof createRuntimeNotifierTargets>, 'sendToWorktreeOwner'>
): Pick<RuntimeNotifier, 'emulatorAutoAttach' | 'emulatorPaneFocus' | 'emulatorSessionEnded'> {
  return {
    emulatorAutoAttach: (worktreeId, info, openTab, split) =>
      targets.sendToWorktreeOwner(worktreeId, 'ui:emulatorAutoAttach', {
        worktreeId,
        info,
        ...(openTab === false ? { openTab } : {}),
        ...(split ? { split } : {})
      }),
    emulatorPaneFocus: (worktreeId) =>
      targets.sendToWorktreeOwner(worktreeId, 'emulator:pane-focus', { worktreeId }),
    emulatorSessionEnded: (worktreeId, deviceUdid, deviceStopped) =>
      targets.sendToWorktreeOwner(worktreeId, 'emulator:session-ended', {
        worktreeId,
        deviceUdid,
        deviceStopped
      })
  }
}
