/**
 * The WSL mover's part of main-process startup: registers the desktop rewrite stores, resets or
 * finishes interrupted moves, then keeps retained rows marked and retries a failed host step.
 */
import type { Store } from '../../loading-store/store'
import { recoverInterruptedWslMoves } from '../cutover-recovery/wsl-move-reset'
import { isWslDistroRegistered } from '../../../wsl/discovery/wsl-distro-registry-id'
import { runWslMoveStartupRewrite } from './wsl-move-startup-rewrite'
import { installWslMoveRetention } from '../cutover-recovery/wsl-move-retention'
import { registerWslMoveDesktopRewriteRegistry } from '../desktop-state/wsl-move-desktop-rewrite-registry'
import { disableLocalAutomationsOfEarlierWslMoves } from '../desktop-state/wsl-move-local-automations-rewrite'
import { sweepOrphanedWslMoveSleptSpools } from '../terminal-state/wsl-move-slept-spool-sweep'
import { settleInterruptedWslMoveUndos } from '../cutover-recovery/wsl-move-undo-host-automations'
import { enableWslHostAutomations } from '../../../wsl/host-lifecycle/wsl-host-automation-enable'
import {
  scheduleWslMoveRewriteRetry,
  setWslMoveHostAutomationRestorer
} from '../cutover-recovery/wsl-move-rewrite-retry'
import {
  disableWslHostAutomations,
  restoreWslHostAutomations
} from '../../../wsl/host-lifecycle/wsl-host-automation-disable'
import { orchestrationDbFile } from '../../../runtime/orchestration/db/orchestration-db-file'
import type { WslMoveBrowserCookieCopyDependencies } from '../desktop-state/wsl-move-browser-cookie-copy'

import { runAsWslBridgeMove } from '../../../wsl/host-lifecycle/wsl-bridge-offline'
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
  registeredStores.add(store)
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
  if (options.installRetention !== false) {
    installWslMoveRetention({ userDataPath, store })
  }
}

/**
 * Resolves once interrupted moves are reset or finished; the core's startup waits on it, bounded.
 * The browser sessions live in main, so the caller supplies the cookie copy's access to them.
 */
export function startWslMoveStartup(
  userDataPath: string,
  store: Store,
  browserCookies: WslMoveBrowserCookieCopyDependencies
): Promise<void> {
  ensureWslMoveStartupRegistered(userDataPath, store, browserCookies, { installRetention: false })
  // Resets a move interrupted before commit, then finishes one that committed. Gated off,
  // neither runs.
  const ready = runWslMoveStartupRewrite(
    { userDataPath },
    {
      // Resetting a move puts the project back as it was, which may read it while offline.
      recover: () =>
        runAsWslBridgeMove(async () => {
          await recoverInterruptedWslMoves(userDataPath, undefined, (distro, distroGuid) =>
            isWslDistroRegistered(distro, distroGuid)
          )
          sweepOrphanedWslMoveSleptSpools(userDataPath)
          settleInterruptedWslMoveUndos(userDataPath)
          // Best-effort: a copy left on here only skips its runs, as before this catch-up existed.
          await disableLocalAutomationsOfEarlierWslMoves(userDataPath, store).catch((error) => {
            console.warn('[wsl-move] Could not turn off moved automations here:', error)
          })
        })
    }
  )
  // Re-marks retained rows a downgrade stripped; never awaited, since nothing it writes gates a read.
  void ready.then(() => {
    installWslMoveRetention({ userDataPath, store })
    // A committed move's host step (automations back on) that failed retries until it lands.
    scheduleWslMoveRewriteRetry(userDataPath)
  })
  return ready
}
