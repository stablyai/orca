import { clipboard } from 'electron'

export const CLIPBOARD_WRITE_VERIFICATION_FAILED_ERROR = 'Clipboard write verification failed'

// Electron can silently leave the Windows clipboard unchanged under contention.
export async function writeClipboardTextAndVerify(text: string): Promise<void> {
  const before = await clipboard.readText()
  await clipboard.writeText(text)
  const after = await clipboard.readText()
  // Why: reads are async, so a newer copy can land before the read-back; only an unchanged clipboard proves the write was lost.
  // Strict identity: multi-line TUI content must round-trip byte-for-byte.
  if (after !== text && after === before) {
    throw new Error(CLIPBOARD_WRITE_VERIFICATION_FAILED_ERROR)
  }
}
