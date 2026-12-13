import { clipboard } from 'electron'

export const CLIPBOARD_WRITE_VERIFICATION_FAILED_ERROR = 'Clipboard write verification failed'

// Windows-only read-back (silent-write bug #10827); on macOS it can block main on a promised pasteboard item (#58572).
export async function writeClipboardTextAndVerify(text: string): Promise<void> {
  await clipboard.writeText(text)
  if (process.platform === 'win32' && (await clipboard.readText()) !== text) {
    throw new Error(CLIPBOARD_WRITE_VERIFICATION_FAILED_ERROR)
  }
}
