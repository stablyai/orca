import { dirname, join } from 'node:path'
import { spawnProcess } from '@orca/process-host'
import { ClipboardUnresponsiveError } from '../../../shared/clipboard/clipboard-text'

const HELPER_START_TIMEOUT_MS = 250
/** Past AppKit's own two-minute limit for one owner. */
const HELPER_MAX_WAIT_MS = 130_000
const EXIT_REPLACED = 3
const EXIT_OWNER_TIMED_OUT = 4

/**
 * macOS apps can promise clipboard data and deliver it on first read, blocking the reader for up to
 * two minutes. A helper process takes that wait; the pasteboard server then holds the data, so our
 * own read returns at once. Any helper failure falls through to that read.
 */
export async function settleMacClipboard(content: 'text' | 'content'): Promise<void> {
  if (process.platform !== 'darwin') {
    return
  }
  const code = await runSettleHelper(content).catch(() => null)
  if (code === EXIT_REPLACED || code === EXIT_OWNER_TIMED_OUT) {
    throw new ClipboardUnresponsiveError()
  }
}

function runSettleHelper(content: 'text' | 'content'): Promise<number | null> {
  return new Promise((resolve) => {
    const helper = spawnProcess({
      program: join(dirname(process.execPath), 'orca-keyboard-layout'),
      args: ['settle-pasteboard', content],
      stdio: ['ignore', 'pipe', 'ignore']
    })
    const giveUp = (code: number | null) => (): void => {
      resolve(code)
      helper.kill()
    }
    let timer = setTimeout(giveUp(null), HELPER_START_TIMEOUT_MS)
    const finish = (code: number | null): void => {
      clearTimeout(timer)
      resolve(code)
    }
    helper.stdout?.once('data', () => {
      clearTimeout(timer)
      timer = setTimeout(giveUp(EXIT_OWNER_TIMED_OUT), HELPER_MAX_WAIT_MS)
    })
    helper.stdout?.on('error', () => undefined)
    helper.once('error', () => finish(null))
    helper.once('exit', finish)
  })
}
