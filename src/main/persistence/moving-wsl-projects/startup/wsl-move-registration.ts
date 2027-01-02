/**
 * On-demand registration for WSL move desktop rewrites, host automation restorers, and retention.
 * Kept separate from `wsl-move-startup.ts` so IPC wiring never pulls startup recovery modules.
 */
import type { Store } from '../../loading-store/store'
import { installWslMoveRetention } from '../cutover-recovery/wsl-move-retention'
import { registerWslMoveDesktopRewriteRegistry } from '../desktop-state/wsl-move-desktop-rewrite-registry'
import { enableWslHostAutomations } from '../../../wsl/host-lifecycle/automations/wsl-host-automation-enable'
import { setWslMoveHostAutomationRestorer } from '../cutover-recovery/wsl-move-rewrite-retry'
import {
  disableWslHostAutomations,
  restoreWslHostAutomations
} from '../../../wsl/host-lifecycle/automations/wsl-host-automation-disable'
import { orchestrationDbFile } from '../../../runtime/orchestration/db/orchestration-db-file'
import type { WslMoveBrowserCookieCopyDependencies } from '../desktop-state/wsl-move-browser-cookie-copy'

const registeredStores = new WeakSet<Store>()

/** Idempotently registers desktop rewrite/retry hooks (and optionally retention) when a move starts on demand. */
export function ensureWslMoveStartupRegistered(
  userDataPath: string,
  store: Store,
  browserCookies: WslMoveBrowserCookieCopyDependencies,
  options: { installRetention?: boolean } = {}
): void {
  if (registeredStores.has(store)) {
    return
  }
  setWslMoveHostAutomationRestorer({
    restore: (environmentId, ids, signal) =>
      restoreWslHostAutomations(userDataPath, environmentId, ids, signal),
    disable: (environmentId, ids, signal) =>
      disableWslHostAutomations(userDataPath, environmentId, ids, signal)
  })
  registerWslMoveDesktopRewriteRegistry({
    userDataPath,
    profile: store,
    orchestrationDatabasePath: orchestrationDbFile(userDataPath),
    hostAutomations: {
      enable: (environmentId, ids, signal, onSettled) =>
        enableWslHostAutomations(userDataPath, environmentId, ids, signal, onSettled)
    },
    browserCookies
  })
  registeredStores.add(store)
  if (options.installRetention !== false) {
    installWslMoveRetention({ userDataPath, store })
  }
}
