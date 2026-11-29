import { clipboard } from 'electron'

export const CLIPBOARD_WRITE_VERIFICATION_FAILED_ERROR = 'Clipboard write verification failed'
export const CLIPBOARD_NATIVE_WRITE_FAILED_ERROR = 'Clipboard native write failed'
const LATE_VISIBILITY_RECHECK_MS = 50
const READ_BACK_TIMEOUT_MS = 1000
const READ_BACK_TIMED_OUT = Symbol('read-back timed out')

type ClipboardTextWriteVerifyDeps = {
  platform: NodeJS.Platform
  writeText: (text: string) => Promise<void> | void
  readText: () => Promise<string> | string
  /** Resolves after ms, or as soon as signal aborts (so a won race clears its timer). */
  wait: (ms: number, signal?: AbortSignal) => Promise<void>
}

export function createClipboardTextWriteVerifier(deps: ClipboardTextWriteVerifyDeps) {
  async function readBackMatches(text: string): Promise<boolean> {
    const timeout = new AbortController()
    try {
      // A held Windows clipboard can stall the read; give up rather than block the write queue.
      const read = await Promise.race([
        Promise.resolve(deps.readText()),
        deps.wait(READ_BACK_TIMEOUT_MS, timeout.signal).then(() => READ_BACK_TIMED_OUT)
      ])
      // Strict identity: multi-line TUI content must round-trip byte-for-byte.
      return read === text
    } catch {
      return false
    } finally {
      timeout.abort()
    }
  }
  return async function writeClipboardTextAndVerify(text: string): Promise<void> {
    try {
      await deps.writeText(text)
    } catch (error) {
      throw new Error(CLIPBOARD_NATIVE_WRITE_FAILED_ERROR, { cause: error })
    }
    // Only Windows can leave the clipboard unchanged after a write that reported success (#8977).
    if (deps.platform !== 'win32') {
      return
    }
    if (await readBackMatches(text)) {
      return
    }
    // Electron 45's async write can surface a moment late; re-read once and never rewrite, so a newer copy survives.
    await deps.wait(LATE_VISIBILITY_RECHECK_MS)
    if (!(await readBackMatches(text))) {
      throw new Error(CLIPBOARD_WRITE_VERIFICATION_FAILED_ERROR)
    }
  }
}

/** setTimeout that an abort both resolves and clears, so a won race leaves no timer behind. */
export function waitOrAbort(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    const timer = setTimeout(resolve, ms)
    signal?.addEventListener(
      'abort',
      () => {
        clearTimeout(timer)
        resolve()
      },
      { once: true }
    )
  })
}

export const writeClipboardTextAndVerify = createClipboardTextWriteVerifier({
  platform: process.platform,
  writeText: (text) => clipboard.writeText(text),
  readText: () => clipboard.readText(),
  wait: waitOrAbort
})
