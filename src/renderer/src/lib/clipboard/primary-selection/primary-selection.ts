import type { ReadClipboardTextOptions } from '../../../../../shared/clipboard/clipboard-text'

export const PRIMARY_SELECTION_MAX_LENGTH = 65_536
const PRIMARY_SELECTION_MAX_BYTES = PRIMARY_SELECTION_MAX_LENGTH * 4

const PRIMARY_SELECTION_NATIVE_PASTE_SUPPRESSION_MS = 750

let enabled = false
let primarySelectionText = ''
let primarySelectionRevision = 0
let nativePasteSuppressionUntil = 0

type SelectionClipboardApi = {
  readSelectionClipboardText: (options?: ReadClipboardTextOptions) => Promise<string>
  writeSelectionClipboardText: (text: string) => Promise<void>
}

function isLinuxUserAgent(userAgent: string): boolean {
  return !userAgent.includes('Mac') && !userAgent.includes('Windows') && userAgent.includes('Linux')
}

function getUserAgent(): string {
  return typeof navigator === 'undefined' ? '' : navigator.userAgent
}

function getSelectionClipboardApi(): SelectionClipboardApi | null {
  if (typeof window === 'undefined') {
    return null
  }
  const uiApi = window.api?.ui
  if (
    typeof uiApi?.readSelectionClipboardText !== 'function' ||
    typeof uiApi.writeSelectionClipboardText !== 'function'
  ) {
    return null
  }
  return uiApi
}

export function shouldUseSystemPrimarySelectionClipboard(userAgent = getUserAgent()): boolean {
  return isLinuxUserAgent(userAgent) && getSelectionClipboardApi() !== null
}

function canStorePrimarySelectionText(text: string): boolean {
  return enabled && text.length > 0 && text.length <= PRIMARY_SELECTION_MAX_LENGTH
}

export function setPrimarySelectionEnabled(nextEnabled: boolean): void {
  enabled = nextEnabled
  if (!enabled) {
    primarySelectionText = ''
    primarySelectionRevision++
    nativePasteSuppressionUntil = 0
  }
}

// Only X11/Linux emits Chromium’s native paste after PTY middle-click injection; suppress that follow-up to avoid duplicates without swallowing pastes elsewhere.
export function armPrimarySelectionNativePasteSuppression(now: number = Date.now()): void {
  if (!enabled || !isLinuxUserAgent(getUserAgent())) {
    return
  }
  nativePasteSuppressionUntil = now + PRIMARY_SELECTION_NATIVE_PASTE_SUPPRESSION_MS
}

// Consume once; keyboard paste within the same 750ms window must remain available.
export function consumePrimarySelectionNativePasteSuppression(now: number = Date.now()): boolean {
  if (!enabled || nativePasteSuppressionUntil === 0 || now > nativePasteSuppressionUntil) {
    return false
  }
  nativePasteSuppressionUntil = 0
  return true
}

export function isPrimarySelectionEnabled(): boolean {
  return enabled
}

export function getPrimarySelectionText(): string {
  return enabled ? primarySelectionText : ''
}

export function getPrimarySelectionRevision(): number {
  return primarySelectionRevision
}

export function setPrimarySelectionText(text: string): boolean {
  if (!canStorePrimarySelectionText(text)) {
    return false
  }
  primarySelectionText = text
  primarySelectionRevision++
  const selectionClipboardApi = shouldUseSystemPrimarySelectionClipboard()
    ? getSelectionClipboardApi()
    : null
  if (selectionClipboardApi) {
    void selectionClipboardApi.writeSelectionClipboardText(text).catch(() => {})
    return true
  }

  return true
}

export async function readPrimarySelectionText(): Promise<string> {
  if (!enabled) {
    return ''
  }
  const selectionClipboardApi = shouldUseSystemPrimarySelectionClipboard()
    ? getSelectionClipboardApi()
    : null
  if (!selectionClipboardApi) {
    return primarySelectionText
  }
  try {
    return await selectionClipboardApi.readSelectionClipboardText({
      maxBytes: PRIMARY_SELECTION_MAX_BYTES
    })
  } catch {
    return primarySelectionText
  }
}
