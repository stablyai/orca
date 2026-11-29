import { clipboard } from 'electron'

export const CLIPBOARD_WRITE_VERIFICATION_FAILED_ERROR = 'Clipboard write verification failed'
export const CLIPBOARD_NATIVE_WRITE_FAILED_ERROR = 'Clipboard native write failed'
const LATE_VISIBILITY_RECHECK_MS = 50

type ClipboardTextWriteVerifyDeps = {
  platform: NodeJS.Platform
  writeText: (text: string) => Promise<void> | void
  readText: () => Promise<string> | string
  wait: (ms: number) => Promise<void>
}

export function createClipboardTextWriteVerifier(deps: ClipboardTextWriteVerifyDeps) {
  async function readBackMatches(text: string): Promise<boolean> {
    try {
      // Strict identity: multi-line TUI content must round-trip byte-for-byte.
      return (await deps.readText()) === text
    } catch {
      return false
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

export const writeClipboardTextAndVerify = createClipboardTextWriteVerifier({
  platform: process.platform,
  writeText: (text) => clipboard.writeText(text),
  readText: () => clipboard.readText(),
  wait: (ms) => new Promise((resolve) => setTimeout(resolve, ms))
})
