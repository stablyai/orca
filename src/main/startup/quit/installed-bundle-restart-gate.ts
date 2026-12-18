import type { InstalledBundleRecoveryVerdict } from './installed-bundle-replacement'

export type InstalledBundleTerminalKind = 'incomplete' | 'stale'
export type InstalledBundleFailureVerdict = 'replaced' | InstalledBundleTerminalKind

const DEFAULT_CHECK_TIMEOUT_MS = 1_000

export type InstalledBundleRestartGateDeps = {
  inspectInstalledBundle: () => Promise<InstalledBundleRecoveryVerdict>
  isQuitting: () => boolean
  /** Registers the relaunch synchronously; throws when it could not be registered. */
  registerRelaunch: () => void
  quitForRelaunch: () => Promise<void>
  showTerminalPrompt: (kind: InstalledBundleTerminalKind) => Promise<void>
  recordRendererExitBreadcrumb: (verdict: InstalledBundleFailureVerdict) => void
  checkTimeoutMs?: number
}

export type InstalledBundleRestartGate = {
  /** Probes on failure and returns whether ordinary renderer recovery may proceed. */
  onRendererFailure: () => Promise<boolean>
  /** Joins any in-flight check (or starts one) before issuing a reload or escalation. */
  canRecoverRenderer: () => Promise<boolean>
  requestRestart: () => Promise<void>
  /** Releases replaced-bundle reload hold on quit veto; keeps terminalHold latched. */
  onQuitAborted: () => void
  onReloadHoldReleased: (listener: () => void) => () => void
  isReloadSuppressed: () => boolean
  getTerminalHold: () => InstalledBundleTerminalKind | null
}

/**
 * Coordinates replaced, missing, and stale installed-bundle recovery across the process so
 * relaunch registers at most once and broken installs never crash-loop on Reload.
 */
export function createInstalledBundleRestartGate(
  deps: InstalledBundleRestartGateDeps
): InstalledBundleRestartGate {
  let inFlightCheck: Promise<boolean> | null = null
  let relaunchRegistered = false
  let quitting = false
  // Only a confirmed replacement or terminal bundle fault holds back reloads.
  let reloadSuppressed = false
  let terminalHold: InstalledBundleTerminalKind | null = null
  let terminalPromptShown = false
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

  const triggerTerminalPrompt = (kind: InstalledBundleTerminalKind): void => {
    if (terminalPromptShown || deps.isQuitting() || quitting) {
      return
    }
    terminalPromptShown = true
    void deps.showTerminalPrompt(kind).catch((error: unknown) => {
      terminalPromptShown = false
      console.warn(
        '[app] Failed to show installed bundle recovery prompt:',
        error instanceof Error ? error.name : typeof error
      )
    })
  }

  const latchTerminalHold = (kind: InstalledBundleTerminalKind): void => {
    terminalHold = kind
    reloadSuppressed = true
    deps.recordRendererExitBreadcrumb(kind)
    triggerTerminalPrompt(kind)
  }

  // Bound inconclusive I/O and ignore late completions of a hung stat after timeout.
  const inspectBounded = (): Promise<InstalledBundleRecoveryVerdict> =>
    new Promise((resolve) => {
      let settled = false
      const finish = (verdict: InstalledBundleRecoveryVerdict): void => {
        if (settled) {
          return
        }
        settled = true
        clearTimeout(timer)
        resolve(verdict)
      }
      const timer = setTimeout(
        () => finish({ status: 'ok' }),
        deps.checkTimeoutMs ?? DEFAULT_CHECK_TIMEOUT_MS
      )
      timer.unref?.()
      void deps.inspectInstalledBundle().then(finish, () => finish({ status: 'ok' }))
    })

  const applyVerdict = (verdict: InstalledBundleRecoveryVerdict): boolean => {
    if (verdict.status === 'ok') {
      return true
    }
    if (terminalHold) {
      triggerTerminalPrompt(terminalHold)
      return false
    }
    if (quitting || deps.isQuitting()) {
      return false
    }
    if (verdict.status === 'incomplete' || verdict.status === 'stale') {
      latchTerminalHold(verdict.status)
      return false
    }
    // After a vetoed restart the registered relaunch waits for the user's own quit; do not force another.
    if (relaunchRegistered) {
      return true
    }
    reloadSuppressed = true
    deps.recordRendererExitBreadcrumb('replaced')
    quitting = true
    try {
      deps.registerRelaunch()
      relaunchRegistered = true
    } catch (error) {
      quitting = false
      releaseReloadHold()
      console.warn(
        '[app] Failed to restart for replaced bundle after renderer exit:',
        error instanceof Error ? error.name : typeof error
      )
      return true
    }
    // Resolve from the disk verdict without awaiting cleanup so a quit veto is never dropped.
    void deps.quitForRelaunch().catch((error: unknown) => {
      quitting = false
      releaseReloadHold()
      console.warn(
        '[app] Failed to restart for replaced bundle after renderer exit:',
        error instanceof Error ? error.name : typeof error
      )
    })
    return false
  }

  const runFailureCheck = (): Promise<boolean> => {
    if (terminalHold) {
      triggerTerminalPrompt(terminalHold)
      return Promise.resolve(false)
    }
    if (reloadSuppressed || quitting || deps.isQuitting()) {
      return Promise.resolve(false)
    }
    if (inFlightCheck) {
      return inFlightCheck
    }
    const checkPromise = inspectBounded().then((verdict) => {
      if (inFlightCheck === checkPromise) {
        inFlightCheck = null
      }
      return applyVerdict(verdict)
    })
    inFlightCheck = checkPromise
    return checkPromise
  }

  const requestRestart = async (): Promise<void> => {
    if (terminalHold) {
      triggerTerminalPrompt(terminalHold)
      return
    }
    if (quitting || deps.isQuitting()) {
      return
    }
    // Latch before async revalidation so concurrent Restart clicks or deaths cannot race.
    quitting = true
    const verdict = await inspectBounded()
    if (verdict.status === 'incomplete') {
      quitting = false
      latchTerminalHold('incomplete')
      return
    }
    if (deps.isQuitting()) {
      quitting = false
      return
    }
    if (!relaunchRegistered) {
      try {
        deps.registerRelaunch()
      } catch (error) {
        quitting = false
        throw error
      }
      relaunchRegistered = true
    }
    // Stays latched until the quit is vetoed: cleanup can resolve long before the quit lands.
    try {
      await deps.quitForRelaunch()
    } catch (error) {
      quitting = false
      throw error
    }
  }

  return {
    onRendererFailure: runFailureCheck,
    canRecoverRenderer: runFailureCheck,
    requestRestart,
    onQuitAborted: () => {
      quitting = false
      if (terminalHold) {
        // Keep terminalHold latched; reset the prompt latch so later demand reoffers Quit without a modal loop.
        terminalPromptShown = false
        return
      }
      releaseReloadHold()
    },
    onReloadHoldReleased: (listener) => {
      releaseListeners.add(listener)
      return () => releaseListeners.delete(listener)
    },
    isReloadSuppressed: () => reloadSuppressed,
    getTerminalHold: () => terminalHold
  }
}
