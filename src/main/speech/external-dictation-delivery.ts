export type ClipboardTextApi = {
  readText: () => string
  writeText: (text: string) => void
  availableFormats?: () => string[]
}

const ALLOWED_TEXT_FORMATS = new Set([
  'text/plain',
  'text/html',
  'text/rtf',
  'public.utf8-plain-text',
  'public.html',
  'public.rtf',
  'utf8_string',
  'string',
  'text',
  'cf_text',
  'cf_unicodetext',
  'html format'
])

type PendingClipboardRestore = {
  deliveryId: number
  text: string
  previousClipboard: string | null
}

const latestDeliveryIds = new WeakMap<ClipboardTextApi, number>()
const pendingRestores = new WeakMap<ClipboardTextApi, PendingClipboardRestore>()

function hasNonTextFormat(clipboard: ClipboardTextApi): boolean {
  if (!clipboard.availableFormats) {
    return false
  }
  try {
    const formats = clipboard.availableFormats()
    return formats.some((format) => !ALLOWED_TEXT_FORMATS.has(format.toLowerCase()))
  } catch {
    return false
  }
}

export type ExternalDictationDeliveryResult =
  | { status: 'empty' }
  | { status: 'pasted'; restoredClipboard: boolean }
  | { status: 'clipboard-fallback' }
  | { status: 'blocked-non-text' }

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

  const deliveryId = (latestDeliveryIds.get(deps.clipboard) ?? 0) + 1
  latestDeliveryIds.set(deps.clipboard, deliveryId)

  // Avoid clobbering images or other non-text clipboard content.
  if (hasNonTextFormat(deps.clipboard)) {
    pendingRestores.delete(deps.clipboard)
    deps.onFallbackNotify?.(text)
    return { status: 'blocked-non-text' }
  }

  let previousClipboard: string | null = null
  const pending = pendingRestores.get(deps.clipboard)
  try {
    const currentText = deps.clipboard.readText()
    previousClipboard =
      pending && currentText === pending.text ? pending.previousClipboard : currentText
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
    pendingRestores.delete(deps.clipboard)
    deps.onFallbackNotify?.(text)
    return { status: 'clipboard-fallback' }
  }

  const shouldRestore = deps.restoreClipboard === true && previousClipboard !== null
  if (shouldRestore) {
    pendingRestores.set(deps.clipboard, { deliveryId, text, previousClipboard })
    const restore = (): void => {
      try {
        // Only restore if this delivery still owns the clipboard and the user
        // has not copied something else in the meantime.
        if (latestDeliveryIds.get(deps.clipboard) === deliveryId) {
          pendingRestores.delete(deps.clipboard)
          if (deps.clipboard.readText() === text) {
            deps.clipboard.writeText(previousClipboard)
          }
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
  } else {
    pendingRestores.delete(deps.clipboard)
  }

  return { status: 'pasted', restoredClipboard: shouldRestore }
}
