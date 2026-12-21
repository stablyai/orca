import type { BrowserWindow } from 'electron'
import {
  restoreSecondaryWindowsSequentially,
  waitForWindowFirstPaint,
  type SequencedWindowRestoreResult
} from './window-list-sequenced-restore'
import type { PlannedSecondaryRestoreWindow, WindowRestorePlan } from './window-list-types'

export type RestoreSecondaryWindowsOptions = {
  readonly prepareRestore?: () => void | Promise<unknown>
  readonly onComplete?: (result: SequencedWindowRestoreResult) => void | Promise<void>
}

export type PendingInterruptedRestore = {
  readonly primaryWindow: BrowserWindow
  readonly remainingSecondaries: readonly PlannedSecondaryRestoreWindow[] | null
  readonly hasPrunedKeys: boolean
  readonly prepareRestore?: () => void | Promise<unknown>
  readonly onComplete?: (result: SequencedWindowRestoreResult) => void | Promise<void>
}

export type WindowListRestoreRunnerHost = {
  readonly awaitStartupLoad: () => Promise<unknown>
  readonly isFrozenForQuit: () => boolean
  readonly isRestoring: () => boolean
  readonly setRestoreFlags: (flags: {
    awaitingLaunchRestore?: boolean
    restoring?: boolean
  }) => void
  readonly getStartupPlanForPrimary: (primaryWindow: BrowserWindow) => WindowRestorePlan
  readonly hasPainted: (window: BrowserWindow) => boolean
  readonly firstPaintFallbackMs: number
  readonly yieldAfterPaint?: () => Promise<void>
  readonly openRestoredSecondary: (
    planned: PlannedSecondaryRestoreWindow
  ) => Promise<BrowserWindow | null>
  readonly writeSnapshotNow: () => Promise<void>
  readonly withRestoreController: <T>(run: (signal: AbortSignal) => Promise<T>) => Promise<T>
  readonly setInterruptedRestore: (pending: PendingInterruptedRestore | null) => void
  readonly scheduleResumeInterruptedRestore: () => void
}

/** Run one startup restore pass (or resume an interrupted one), persisting only once complete. */
export type WindowListRestoreController = {
  readonly run: (attempt: PendingInterruptedRestore) => Promise<SequencedWindowRestoreResult>
  readonly abort: () => void
  readonly hasInterrupted: () => boolean
  readonly resumeInterrupted: () => void
  readonly reset: () => void
}

export function createWindowListRestoreRunner(
  host: Omit<
    WindowListRestoreRunnerHost,
    'withRestoreController' | 'setInterruptedRestore' | 'scheduleResumeInterruptedRestore'
  >
): WindowListRestoreController {
  let activeController: AbortController | null = null
  let interruptedRestore: PendingInterruptedRestore | null = null

  const withRestoreController = async <T>(run: (signal: AbortSignal) => Promise<T>): Promise<T> => {
    const controller = new AbortController()
    activeController = controller
    try {
      return await run(controller.signal)
    } finally {
      if (activeController === controller) {
        activeController = null
      }
    }
  }

  const run = (attempt: PendingInterruptedRestore): Promise<SequencedWindowRestoreResult> =>
    executeWindowListRestoreAttempt(
      {
        ...host,
        withRestoreController,
        setInterruptedRestore: (pending) => {
          interruptedRestore = pending
        },
        scheduleResumeInterruptedRestore: () => {
          resumeInterrupted()
        }
      },
      attempt
    )

  const resumeInterrupted = (): void => {
    const pending = interruptedRestore
    if (!pending || host.isFrozenForQuit()) {
      return
    }
    interruptedRestore = null
    void run(pending).catch((error: unknown) => {
      console.warn('[window-list] Resuming interrupted window restore failed:', error)
    })
  }

  return {
    run,
    abort: () => {
      activeController?.abort()
      activeController = null
    },
    hasInterrupted: () => interruptedRestore !== null,
    resumeInterrupted,
    reset: () => {
      activeController?.abort()
      activeController = null
      interruptedRestore = null
    }
  }
}

async function executeWindowListRestoreAttempt(
  host: WindowListRestoreRunnerHost,
  attempt: PendingInterruptedRestore
): Promise<SequencedWindowRestoreResult> {
  const { primaryWindow, prepareRestore, onComplete } = attempt
  let secondaries = attempt.remainingSecondaries
  let hasPrunedKeys = attempt.hasPrunedKeys

  if (secondaries === null) {
    await Promise.all([host.awaitStartupLoad(), prepareRestore?.()])
    if (host.isFrozenForQuit()) {
      host.setInterruptedRestore({
        primaryWindow,
        remainingSecondaries: null,
        hasPrunedKeys: false,
        prepareRestore,
        onComplete
      })
      return { restoredKeys: [], failedKeys: [], skippedKeys: [], aborted: true }
    }
    const plan = host.getStartupPlanForPrimary(primaryWindow)
    secondaries = plan.secondaries
    hasPrunedKeys = plan.prunedKeys.length > 0
  }

  if (secondaries.length === 0) {
    if (hasPrunedKeys || host.isRestoring()) {
      let aborted = false
      await host.withRestoreController(async (signal) => {
        await waitForWindowFirstPaint(primaryWindow, {
          alreadyPainted: host.hasPainted(primaryWindow),
          fallbackMs: host.firstPaintFallbackMs,
          signal
        })
        if (host.isFrozenForQuit() || signal.aborted) {
          aborted = true
          host.setInterruptedRestore({
            primaryWindow,
            remainingSecondaries: [],
            hasPrunedKeys: true,
            onComplete
          })
          return
        }
        host.setInterruptedRestore(null)
        host.setRestoreFlags({ awaitingLaunchRestore: false, restoring: false })
        await host.writeSnapshotNow()
      })
      if (aborted) {
        if (!host.isFrozenForQuit()) {
          host.scheduleResumeInterruptedRestore()
        }
        return { restoredKeys: [], failedKeys: [], skippedKeys: [], aborted: true }
      }
      const completed: SequencedWindowRestoreResult = {
        restoredKeys: [],
        failedKeys: [],
        skippedKeys: [],
        aborted: false
      }
      await onComplete?.(completed)
      return completed
    }
    host.setInterruptedRestore(null)
    host.setRestoreFlags({ awaitingLaunchRestore: false })
    const completed: SequencedWindowRestoreResult = {
      restoredKeys: [],
      failedKeys: [],
      skippedKeys: [],
      aborted: false
    }
    await onComplete?.(completed)
    return completed
  }

  // Pause disk writes during restore so an early quit or crash never clobbers un-restored windows.
  host.setRestoreFlags({ awaitingLaunchRestore: false, restoring: true })
  const plannedSecondaries = secondaries
  return await host.withRestoreController(async (signal) => {
    const result = await restoreSecondaryWindowsSequentially({
      primaryWindow,
      secondaries: plannedSecondaries,
      openSecondary: (planned) => host.openRestoredSecondary(planned),
      hasPainted: (window) => host.hasPainted(window),
      signal,
      firstPaintFallbackMs: host.firstPaintFallbackMs,
      ...(host.yieldAfterPaint ? { yieldAfterPaint: host.yieldAfterPaint } : {})
    })
    if (host.isFrozenForQuit() || signal.aborted || result.aborted) {
      const skipped = new Set(result.skippedKeys)
      host.setInterruptedRestore({
        primaryWindow,
        remainingSecondaries: plannedSecondaries.filter((entry) => skipped.has(entry.windowKey)),
        hasPrunedKeys,
        onComplete
      })
      if (!host.isFrozenForQuit()) {
        host.scheduleResumeInterruptedRestore()
      }
      return { ...result, aborted: true }
    }
    host.setInterruptedRestore(null)
    host.setRestoreFlags({ restoring: false })
    await host.writeSnapshotNow()
    await onComplete?.(result)
    return result
  })
}
