import { createListenerSet } from '#shared/collections/listener-set'

type RestartReason = 'installed-bundle-replaced' | 'renderer-crash-loop' | 'renderer-launch-failed'

export type InstalledBundleRestartGateDeps = {
  isInstalledBundleReplaced: () => Promise<boolean>
  isInstalledBundleIncomplete: () => Promise<boolean>
  /** False when a bounded wait ends with the bundle still incomplete. */
  waitForInstalledBundle: () => Promise<boolean>
  isQuitting: () => boolean
  /** Registers the relaunch synchronously; throws when it could not be registered. */
  registerRelaunch: (reason: RestartReason) => void
  quitForRelaunch: () => Promise<void>
  recordRendererExitBreadcrumb: () => void
  recordIncompleteBundleBreadcrumb: () => void
}

export type InstalledBundleRestartGate = {
  onRendererExit: () => Promise<void>
  requestRestart: (reason?: RestartReason) => Promise<void>
  isRestarting: () => boolean
  /** Releases the reload hold and wakes held-back renderer recovery. */
  onQuitAborted: () => void
  onReloadHoldReleased: (listener: () => void) => () => void
  isReloadSuppressed: () => boolean
}

/**
 * A main renderer that dies after the bundle on disk was replaced cannot be reloaded: the new
 * renderer meets the old main process and dies or loads blank again. Only a restart recovers.
 * One gate per process, shared with the focus prompt, so a relaunch is registered at most once.
 */
export function createInstalledBundleRestartGate(
  deps: InstalledBundleRestartGateDeps
): InstalledBundleRestartGate {
  let checking = false
  let relaunchRegistered = false
  let quitting = false
  // Waiting again after a timeout would space reloads too far apart for the crash-loop prompt.
  let bundleWaitTimedOut = false
  // Suppress reloads only for a replaced or incomplete bundle, or an accepted renderer restart.
  let reloadSuppressed = false
  const releaseListeners = createListenerSet()

  const releaseReloadHold = (): void => {
    if (!reloadSuppressed) {
      return
    }
    reloadSuppressed = false
    releaseListeners.notify()
  }

  const requestRestart = async (
    reason: RestartReason = 'installed-bundle-replaced'
  ): Promise<void> => {
    if (quitting) {
      return
    }
    quitting = true
    if (!relaunchRegistered) {
      try {
        deps.registerRelaunch(reason)
      } catch (error) {
        // Nothing registered and no quit started, so a later attempt may try again.
        quitting = false
        throw error
      }
      relaunchRegistered = true
    }
    if (reason !== 'installed-bundle-replaced') {
      reloadSuppressed = true
    }
    // Stays latched until the quit is vetoed: cleanup can resolve long before the quit lands.
    try {
      await deps.quitForRelaunch()
    } catch (error) {
      quitting = false
      releaseReloadHold()
      throw error
    }
  }

  return {
    onRendererExit: async () => {
      // After a vetoed restart the registered relaunch waits for the user's own quit; do not force another.
      if (checking || reloadSuppressed || relaunchRegistered || deps.isQuitting()) {
        return
      }
      checking = true
      try {
        let complete = !(await deps.isInstalledBundleIncomplete())
        if (!complete && !bundleWaitTimedOut) {
          // Reloads would spend every recovery attempt before the installer finishes.
          reloadSuppressed = true
          deps.recordIncompleteBundleBreadcrumb()
          complete = await deps.waitForInstalledBundle()
          bundleWaitTimedOut = !complete
        }
        const replaced = complete && (await deps.isInstalledBundleReplaced())
        // A focus-prompt restart may have registered, or been vetoed, while the checks ran.
        if (!replaced || relaunchRegistered || quitting || deps.isQuitting()) {
          // A restart already quitting keeps the hold; its veto releases it.
          if (!quitting) {
            releaseReloadHold()
          }
          return
        }
        reloadSuppressed = true
        deps.recordRendererExitBreadcrumb()
        await requestRestart()
      } catch (error) {
        // A restart that failed to start must hand recovery back to the reload path.
        releaseReloadHold()
        console.warn(
          '[app] Failed to restart for replaced bundle after renderer exit:',
          error instanceof Error ? error.name : typeof error
        )
      } finally {
        checking = false
      }
    },
    requestRestart,
    isRestarting: () => quitting,
    onQuitAborted: () => {
      quitting = false
      releaseReloadHold()
    },
    onReloadHoldReleased: releaseListeners.subscribe,
    isReloadSuppressed: () => reloadSuppressed
  }
}
