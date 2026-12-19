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
  onRendererFailure: (isStillValid?: () => boolean) => Promise<boolean>
  canRecoverRenderer: (isStillValid?: () => boolean) => Promise<boolean>
  /** Invalidates pending failure verdicts after a successful load, window close, or window replacement. */
  invalidatePendingChecks: () => void
  requestRestart: () => Promise<void>
  /** Releases replaced-bundle reload hold; keeps terminalHold latched. */
  onQuitAborted: () => void
  onReloadHoldReleased: (listener: () => void) => () => void
  isReloadSuppressed: () => boolean
  getTerminalHold: () => InstalledBundleTerminalKind | null
}

/**
 * A main renderer that dies after the bundle on disk was replaced cannot be reloaded: the new
 * renderer meets the old main process and dies or loads blank again. Only a restart recovers.
 * One gate per process, shared with the focus prompt, so a relaunch is registered at most once.
 */
export function createInstalledBundleRestartGate(
  deps: InstalledBundleRestartGateDeps
): InstalledBundleRestartGate {
  let inFlightCheck: Promise<boolean> | null = null
  let checkGeneration = 0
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
        '[app] Bundle prompt failed:',
        error instanceof Error ? error.name : typeof error
      )
    })
  }

  const latchTerminal = (kind: InstalledBundleTerminalKind): void => {
    terminalHold = kind
    reloadSuppressed = true
    deps.recordRendererExitBreadcrumb(kind)
    triggerTerminalPrompt(kind)
  }

  const inspectBounded = (): Promise<InstalledBundleRecoveryVerdict> =>
    new Promise((resolve) => {
      let settled = false
      const finish = (verdict: InstalledBundleRecoveryVerdict): void => {
        if (!settled) {
          settled = true
          clearTimeout(timer)
          resolve(verdict)
        }
      }
      const timer = setTimeout(
        () => finish({ status: 'ok' }),
        deps.checkTimeoutMs ?? DEFAULT_CHECK_TIMEOUT_MS
      )
      timer.unref?.()
      void deps.inspectInstalledBundle().then(finish, () => finish({ status: 'ok' }))
    })

  const abortRestartHold = (): void => {
    quitting = false
    releaseReloadHold()
  }

  const onAutoRestartFailed = (error: unknown): void => {
    abortRestartHold()
    console.warn(
      '[app] Replaced-bundle restart failed:',
      error instanceof Error ? error.name : typeof error
    )
  }

  const isGateHeld = (checkSuppressed = false): boolean => {
    if (terminalHold) {
      triggerTerminalPrompt(terminalHold)
      return true
    }
    return (checkSuppressed && reloadSuppressed) || quitting
  }

  const applyVerdict = (verdict: InstalledBundleRecoveryVerdict): boolean => {
    if (verdict.status === 'ok') {
      return true
    }
    if (isGateHeld()) {
      return false
    }
    // Leave ordinary reload recovery in charge during external quit, abortable updater preflight, or prior relaunch.
    if (deps.isQuitting() || (verdict.status === 'replaced' && relaunchRegistered)) {
      return true
    }
    if (verdict.status !== 'replaced') {
      latchTerminal(verdict.status)
      return false
    }
    reloadSuppressed = quitting = true
    deps.recordRendererExitBreadcrumb('replaced')
    try {
      deps.registerRelaunch()
      relaunchRegistered = true
    } catch (error) {
      onAutoRestartFailed(error)
      return true
    }
    // Resolve from disk verdict without awaiting cleanup so a quit veto is never dropped.
    void deps.quitForRelaunch().catch(onAutoRestartFailed)
    return false
  }

  const runFailureCheck = (isStillValid?: () => boolean): Promise<boolean> => {
    if (isStillValid?.() === false) {
      return Promise.resolve(true)
    }
    if (isGateHeld(true)) {
      return Promise.resolve(false)
    }
    if (deps.isQuitting()) {
      return Promise.resolve(true)
    }
    if (inFlightCheck) {
      return inFlightCheck
    }
    const gen = checkGeneration
    const check = inspectBounded().then((verdict) => {
      if (inFlightCheck === check) {
        inFlightCheck = null
      }
      return gen !== checkGeneration || isStillValid?.() === false ? true : applyVerdict(verdict)
    })
    return (inFlightCheck = check)
  }

  const requestRestart = async (): Promise<void> => {
    if (isGateHeld() || deps.isQuitting()) {
      return
    }
    reloadSuppressed = quitting = true
    const verdict = await inspectBounded()
    // Require positive replaced revalidation; never relaunch on timeout, ok, stale, or incomplete.
    if (verdict.status !== 'replaced') {
      quitting = false
      latchTerminal('incomplete')
      return
    }
    if (deps.isQuitting()) {
      return abortRestartHold()
    }
    try {
      if (!relaunchRegistered) {
        deps.registerRelaunch()
        relaunchRegistered = true
      }
      await deps.quitForRelaunch()
    } catch (error) {
      abortRestartHold()
      throw error
    }
  }

  return {
    onRendererFailure: runFailureCheck,
    canRecoverRenderer: runFailureCheck,
    invalidatePendingChecks: () => {
      checkGeneration += 1
      inFlightCheck = null
      if (terminalHold && !quitting) {
        terminalPromptShown = false
      }
    },
    requestRestart,
    onQuitAborted: () => {
      quitting = false
      if (terminalHold) {
        // Keep terminalHold latched; reset prompt latch to reoffer on demand without a modal loop.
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
