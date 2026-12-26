import {
  isClipboardTextTooLargeError,
  type ReadClipboardTextOptions
} from '../../../../../shared/clipboard/clipboard-text'
import { fingerprintString } from '#shared/text/string-fingerprint'

export const PRIMARY_SELECTION_MAX_LENGTH = 65_536
const PRIMARY_SELECTION_MAX_BYTES = PRIMARY_SELECTION_MAX_LENGTH * 4

const PRIMARY_SELECTION_NATIVE_PASTE_SUPPRESSION_MS = 750

type RejectedCapture = { source: WeakRef<object>; systemFingerprint?: string }

let enabled = false
let primarySelectionText = ''
let nativePasteSuppressionUntil = 0
let pendingCapture: WeakRef<{ source: object; read: () => string | null }> | undefined
let rejectedCapture: RejectedCapture | undefined
let shortcutListeners = 0
let pendingWrite: Promise<void> | undefined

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
    pendingCapture = undefined
    rejectedCapture = undefined
    pendingWrite = undefined
    primarySelectionText = ''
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

export function registerPrimarySelectionShortcut(): () => void {
  shortcutListeners++
  return () => {
    shortcutListeners--
  }
}

function rejectPrimarySelectionCapture(source: object): void {
  const rejected: RejectedCapture = { source: new WeakRef(source) }
  rejectedCapture = rejected
  if (shortcutListeners > 0 && shouldUseSystemPrimarySelectionClipboard()) {
    // Linux PRIMARY may already differ from Orca's last write. Remember only its fingerprint.
    void getSelectionClipboardApi()
      ?.readSelectionClipboardText({ maxBytes: PRIMARY_SELECTION_MAX_BYTES })
      .then((text) => {
        rejected.systemFingerprint = fingerprintString(text)
      })
      .catch(() => {})
  }
}

// A cancelled selection returns null. A live selection can still be empty or too large.
export function deferPrimarySelectionCapture(
  source: object,
  read: () => string | null
): () => void {
  const capture = { source, read }
  pendingCapture = new WeakRef(capture)
  return () => {
    if (pendingCapture?.deref() === capture) {
      pendingCapture = undefined
      const text = read()
      if (text !== null && !setPrimarySelectionText(text)) {
        rejectPrimarySelectionCapture(source)
      }
    }
  }
}

export function releasePrimarySelectionSource(
  source: object,
  reason: 'cleared' | 'disposed'
): void {
  if (rejectedCapture?.source.deref() === source) {
    rejectedCapture = undefined
  }
  if (reason === 'disposed' && pendingCapture?.deref()?.source === source) {
    pendingCapture = undefined
  }
}

export function flushPrimarySelectionCapture(source?: object): string | undefined {
  const capture = pendingCapture?.deref()
  if (!capture || (source && capture.source !== source)) {
    return undefined
  }
  const text = capture.read()
  return text !== null && setPrimarySelectionText(text) ? text : ''
}

export async function readPrimarySelectionForShortcut(): Promise<string> {
  const rejected = rejectedCapture
  const blocked = Boolean(rejected?.source.deref())
  // A second shortcut can arrive before Linux has published the first capture.
  if (pendingWrite) {
    return blocked ? '' : primarySelectionText
  }
  if (blocked && !rejected?.systemFingerprint) {
    return ''
  }
  const text = await readPrimarySelectionText()
  if (rejectedCapture !== rejected || pendingCapture?.deref()) {
    return ''
  }
  if (
    blocked &&
    (text === primarySelectionText || fingerprintString(text) === rejected?.systemFingerprint)
  ) {
    return ''
  }
  return text
}

export function setPrimarySelectionText(text: string): boolean {
  if (!canStorePrimarySelectionText(text)) {
    return false
  }
  pendingCapture = undefined
  rejectedCapture = undefined
  primarySelectionText = text
  const selectionClipboardApi = shouldUseSystemPrimarySelectionClipboard()
    ? getSelectionClipboardApi()
    : null
  if (selectionClipboardApi) {
    const write = selectionClipboardApi.writeSelectionClipboardText(text)
    pendingWrite = write
    const settled = (): void => {
      if (pendingWrite === write) {
        pendingWrite = undefined
      }
    }
    void write.then(settled, settled)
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
  } catch (error) {
    return isClipboardTextTooLargeError(error) ? '' : primarySelectionText
  }
}
