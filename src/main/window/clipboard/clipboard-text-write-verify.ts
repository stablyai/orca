import { clipboard } from 'electron'

export const CLIPBOARD_WRITE_VERIFICATION_FAILED_ERROR = 'Clipboard write verification failed'

// Why: a failed read must never block or fail the copy itself.
function readClipboardTextOrUndefined(): Promise<string | undefined> {
  return Promise.resolve()
    .then(() => clipboard.readText())
    .catch(() => undefined)
}

// Electron can silently leave the Windows clipboard unchanged under contention.
export async function writeClipboardTextAndVerify(text: string): Promise<void> {
  const before = await readClipboardTextOrUndefined()
  await clipboard.writeText(text)
  const after = await readClipboardTextOrUndefined()
  // Only an exact, unchanged pre-write value proves the write was lost; newer content means it landed.
  if (after !== undefined && after !== text && after === before) {
    throw new Error(CLIPBOARD_WRITE_VERIFICATION_FAILED_ERROR)
  }
}
