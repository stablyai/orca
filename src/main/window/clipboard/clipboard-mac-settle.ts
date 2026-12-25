import { spawn } from 'node:child_process'
import { dirname, join } from 'node:path'
import { ClipboardUnresponsiveError } from '../../../shared/clipboard/clipboard-text'

const HELPER_START_TIMEOUT_MS = 250
const EXIT_REPLACED = 3
const EXIT_OWNER_TIMED_OUT = 4

export type ClipboardPart = 'text' | 'links' | 'html' | 'image'

/**
 * macOS apps can promise clipboard data and deliver it on first read, blocking the reader for up to
 * two minutes. A helper process takes that wait; the pasteboard server then holds the data, so our
 * own read returns at once. Any helper failure falls through to that read.
 */
export function settleMacClipboard(...parts: ClipboardPart[]): Promise<void> {
  if (process.platform !== 'darwin') {
    return Promise.resolve()
  }
  return new Promise((resolve, reject) => {
    const helper = spawn(
      join(dirname(process.execPath), 'orca-keyboard-layout'),
      ['settle-pasteboard', ...parts],
      { stdio: ['ignore', 'pipe', 'ignore'] }
    )
    const startTimer = setTimeout(resolve, HELPER_START_TIMEOUT_MS)
    helper.stdout.once('data', () => clearTimeout(startTimer))
    helper.once('error', () => {
      clearTimeout(startTimer)
      resolve()
    })
    helper.once('exit', (code) => {
      clearTimeout(startTimer)
      if (code === EXIT_REPLACED || code === EXIT_OWNER_TIMED_OUT) {
        reject(new ClipboardUnresponsiveError())
      } else {
        resolve()
      }
    })
  })
}
