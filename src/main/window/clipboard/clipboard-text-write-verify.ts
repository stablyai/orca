import { clipboard } from 'electron'

export const CLIPBOARD_WRITE_VERIFICATION_FAILED_ERROR = 'Clipboard write verification failed'

// Electron can silently leave the Windows clipboard unchanged under contention.
// The read-back is win32-only: on macOS, clipboard.readText() can block the main
// process while Universal Clipboard fetches a remote pasteboard (issue #58572).
export async function writeClipboardTextAndVerify(text: string): Promise<void> {
  await clipboard.writeText(text)
  if (process.platform !== 'win32') {
    return
  }
  // Strict identity: multi-line TUI content must round-trip byte-for-byte.
  if ((await clipboard.readText()) !== text) {
    throw new Error(CLIPBOARD_WRITE_VERIFICATION_FAILED_ERROR)
  }
}
