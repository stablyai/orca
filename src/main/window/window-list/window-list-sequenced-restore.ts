import type { BrowserWindow } from 'electron'
import type { PlannedSecondaryRestoreWindow } from './window-list-types'

export const DEFAULT_FIRST_PAINT_FALLBACK_MS = 10_000

export type WaitForWindowFirstPaintOptions = {
  alreadyPainted?: boolean
  fallbackMs?: number
  signal?: AbortSignal
}

export type SecondaryWindowOpener = (
  planned: PlannedSecondaryRestoreWindow
) => Promise<BrowserWindow | null> | BrowserWindow | null

export type SequencedWindowRestoreOptions = {
  primaryWindow: BrowserWindow
  secondaries: readonly PlannedSecondaryRestoreWindow[]
  openSecondary: SecondaryWindowOpener
  hasPainted?: (window: BrowserWindow) => boolean
  signal?: AbortSignal
  firstPaintFallbackMs?: number
  yieldAfterPaint?: () => Promise<void>
}

export type SequencedWindowRestoreResult = {
  readonly restoredKeys: string[]
  readonly failedKeys: string[]
  readonly skippedKeys: string[]
  readonly aborted: boolean
}

function defaultYieldAfterPaint(): Promise<void> {
  return new Promise<void>((resolve) => {
    setImmediate(resolve)
  })
}

/**
 * Wait until a window reaches first paint (`ready-to-show`), fails to load, closes,
 * aborts, or hits the bounded fallback so a GPU stall cannot block later windows.
 */
export function waitForWindowFirstPaint(
  window: BrowserWindow,
  options: WaitForWindowFirstPaintOptions = {}
): Promise<void> {
  const { alreadyPainted = false, fallbackMs = DEFAULT_FIRST_PAINT_FALLBACK_MS, signal } = options
  if (
    alreadyPainted ||
    signal?.aborted ||
    window.isDestroyed() ||
    window.webContents.isDestroyed()
  ) {
    return Promise.resolve()
  }

  return new Promise<void>((resolve) => {
    let settled = false
    const contents = window.webContents
    const onDidFailLoad = (
      _event: Electron.Event,
      _errorCode: number,
      _errorDescription: string,
      _validatedURL: string,
      isMainFrame: boolean
    ): void => {
      if (isMainFrame) {
        settle()
      }
    }
    const settle = (): void => {
      if (settled) {
        return
      }
      settled = true
      if (fallbackTimer !== null) {
        clearTimeout(fallbackTimer)
        fallbackTimer = null
      }
      window.off('ready-to-show', settle)
      window.off('closed', settle)
      contents.off('destroyed', settle)
      contents.off('render-process-gone', settle)
      contents.off('did-fail-load', onDidFailLoad)
      signal?.removeEventListener('abort', settle)
      resolve()
    }
    let fallbackTimer: ReturnType<typeof setTimeout> | null = setTimeout(settle, fallbackMs)
    fallbackTimer.unref?.()

    window.once('ready-to-show', settle)
    window.once('closed', settle)
    contents.once('destroyed', settle)
    contents.once('render-process-gone', settle)
    contents.on('did-fail-load', onDidFailLoad)
    signal?.addEventListener('abort', settle, { once: true })
  })
}

/**
 * Restore secondary full windows after the primary window's first paint, strictly one at a time,
 * waiting for each window's first paint before opening the next.
 */
export async function restoreSecondaryWindowsSequentially(
  options: SequencedWindowRestoreOptions
): Promise<SequencedWindowRestoreResult> {
  const {
    primaryWindow,
    secondaries,
    openSecondary,
    hasPainted,
    signal,
    firstPaintFallbackMs = DEFAULT_FIRST_PAINT_FALLBACK_MS,
    yieldAfterPaint = defaultYieldAfterPaint
  } = options

  if (secondaries.length === 0) {
    return { restoredKeys: [], failedKeys: [], skippedKeys: [], aborted: false }
  }

  await waitForWindowFirstPaint(primaryWindow, {
    alreadyPainted: hasPainted?.(primaryWindow) ?? false,
    fallbackMs: firstPaintFallbackMs,
    signal
  })
  if (signal?.aborted) {
    return {
      restoredKeys: [],
      failedKeys: [],
      skippedKeys: secondaries.map((entry) => entry.windowKey),
      aborted: true
    }
  }
  await yieldAfterPaint()

  const restoredKeys: string[] = []
  const failedKeys: string[] = []
  const skippedKeys: string[] = []

  for (let index = 0; index < secondaries.length; index += 1) {
    if (signal?.aborted) {
      for (let rest = index; rest < secondaries.length; rest += 1) {
        skippedKeys.push(secondaries[rest].windowKey)
      }
      return { restoredKeys, failedKeys, skippedKeys, aborted: true }
    }
    const entry = secondaries[index]
    let opened: BrowserWindow | null = null
    try {
      opened = await openSecondary(entry)
    } catch (error) {
      console.warn(
        `[window-list] Failed to restore ${entry.kind} window "${entry.windowKey}":`,
        error
      )
      failedKeys.push(entry.windowKey)
      continue
    }
    if (!opened) {
      skippedKeys.push(entry.windowKey)
      continue
    }
    restoredKeys.push(entry.windowKey)
    await waitForWindowFirstPaint(opened, {
      alreadyPainted: hasPainted?.(opened) ?? false,
      fallbackMs: firstPaintFallbackMs,
      signal
    })
    if (!signal?.aborted && index + 1 < secondaries.length) {
      await yieldAfterPaint()
    }
  }

  return {
    restoredKeys,
    failedKeys,
    skippedKeys,
    aborted: signal?.aborted === true
  }
}
