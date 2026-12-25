import { dirname, join } from 'node:path'
import { spawnProcess } from '@orca/process-host'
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
  return new Promise<number | null>((resolve) => {
    const helper = spawnProcess({
      program: join(dirname(process.execPath), 'orca-keyboard-layout'),
      args: ['settle-pasteboard', ...parts],
      stdio: ['ignore', 'pipe', 'ignore']
    })
    const startTimer = setTimeout(() => resolve(null), HELPER_START_TIMEOUT_MS)
    const finish = (code: number | null): void => {
      clearTimeout(startTimer)
      resolve(code)
    }
    helper.stdout?.once('data', () => clearTimeout(startTimer))
    helper.once('error', () => finish(null))
    helper.once('exit', finish)
  })
    .catch(() => null)
    .then((code) => {
      if (code === EXIT_REPLACED || code === EXIT_OWNER_TIMED_OUT) {
        throw new ClipboardUnresponsiveError()
      }
    })
}
