export type AutomaticRestart = (register: () => void, assertActive: () => void) => Promise<void>

export type InstalledBundleRestartGateDeps = {
  isInstalledBundleReplaced: () => Promise<boolean>
  isQuitting: () => boolean
  /** Registers the relaunch synchronously; throws when it could not be registered. */
  registerRelaunch: () => void
  quitForRelaunch: () => Promise<void>
  restartAfterExit: AutomaticRestart
  recordRendererExitBreadcrumb: () => void
}

export type InstalledBundleRestartGate = {
  onRendererExit: () => Promise<void>
  requestRestart: (automatic?: AutomaticRestart) => Promise<void>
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
  let quitting: symbol | undefined
  // Only a confirmed replacement holds back reloads; a slow or negative check must not strand the window.
  let reloadSuppressed = false
  const releaseListeners = new Set<() => void>()

  const releaseReloadHold = (): void => {
    if (!reloadSuppressed) {
      return
    }
    reloadSuppressed = false
    for (const listener of releaseListeners) {
      listener()
    }
  }

  const register = (): void => {
    if (!relaunchRegistered) {
      deps.registerRelaunch()
      relaunchRegistered = true
    }
  }

  const requestRestart = async (automatic?: AutomaticRestart): Promise<void> => {
    if (quitting) {
      if (automatic) {
        throw new Error('Restart already in progress')
      }
      return
    }
    const attempt = Symbol()
    quitting = attempt
    try {
      // Automatic recovery may lose its requester or acquire a hold during cleanup.
      if (automatic) {
        const assertActive = (): void => {
          if (quitting !== attempt || deps.isQuitting()) {
            throw new Error('Automatic restart superseded')
          }
        }
        await automatic(() => {
          assertActive()
          register()
        }, assertActive)
      } else {
        register()
        await deps.quitForRelaunch()
      }
    } catch (error) {
      if (quitting === attempt) {
        quitting = undefined
      }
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
        const replaced = await deps.isInstalledBundleReplaced()
        // A focus-prompt restart may have registered, or been vetoed, while the stat ran.
        if (!replaced || relaunchRegistered || quitting || deps.isQuitting()) {
          return
        }
        reloadSuppressed = true
        deps.recordRendererExitBreadcrumb()
        await requestRestart(deps.restartAfterExit)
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
    onQuitAborted: () => {
      quitting = undefined
      releaseReloadHold()
    },
    onReloadHoldReleased: (listener) => {
      releaseListeners.add(listener)
      return () => releaseListeners.delete(listener)
    },
    isReloadSuppressed: () => reloadSuppressed
  }
}
