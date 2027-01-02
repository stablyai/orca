export type ClipboardTextApi = {
  readText: () => string
  writeText: (text: string) => void
}

export type ExternalDictationDeliveryResult =
  | { status: 'empty' }
  | { status: 'pasted'; restoredClipboard: boolean }
  | { status: 'clipboard-fallback' }

export type ExternalDictationDeliveryDeps = {
  clipboard: ClipboardTextApi
  pasteToActiveWindow?: () => Promise<boolean> | boolean
  restoreClipboard?: boolean
  restoreDelayMs?: number
  schedule?: (fn: () => void, delayMs: number) => void
  onFallbackNotify?: (text: string) => void
}

/**
 * Delivers dictated text when Orca is unfocused: copies text to the clipboard,
 * attempts to paste into the active external window, and either restores the
 * previous clipboard after a short delay or leaves the text on the clipboard
 * with a fallback notification.
 */
export async function deliverDictationToExternalWindow(
  rawText: string,
  deps: ExternalDictationDeliveryDeps
): Promise<ExternalDictationDeliveryResult> {
  const text = rawText.trim()
  if (!text) {
    return { status: 'empty' }
  }

  let previousClipboard: string | null = null
  try {
    previousClipboard = deps.clipboard.readText()
  } catch {
    previousClipboard = null
  }

  deps.clipboard.writeText(text)

  let pasted = false
  if (deps.pasteToActiveWindow) {
    try {
      pasted = await deps.pasteToActiveWindow()
    } catch {
      pasted = false
    }
  }

  if (!pasted) {
    deps.onFallbackNotify?.(text)
    return { status: 'clipboard-fallback' }
  }

  const shouldRestore = deps.restoreClipboard === true && previousClipboard !== null
  if (shouldRestore) {
    const restore = (): void => {
      try {
        // Only restore if the user has not copied something else in the meantime.
        if (deps.clipboard.readText() === text) {
          deps.clipboard.writeText(previousClipboard)
        }
      } catch {
        // Ignore clipboard errors during restore.
      }
    }
    const delayMs = deps.restoreDelayMs ?? 250
    if (deps.schedule) {
      deps.schedule(restore, delayMs)
    } else {
      setTimeout(restore, delayMs)
    }
  }

  return { status: 'pasted', restoredClipboard: shouldRestore }
}
