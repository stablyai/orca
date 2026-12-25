import { dirname, join } from 'node:path'
import { spawnProcess } from '@orca/process-host'
import { ClipboardUnresponsiveError } from '../../../shared/clipboard/clipboard-text'

const HELPER_START_TIMEOUT_MS = 250
/** Past AppKit's own two-minute limit for one owner. */
const HELPER_MAX_WAIT_MS = 130_000
const EXIT_REPLACED = 3
const EXIT_OWNER_TIMED_OUT = 4

/** Repeated Cmd+V on a stuck clipboard shares one helper. */
const running = new Map<'text' | 'content', Promise<number | null>>()

/**
 * macOS apps can promise clipboard data and deliver it on first read, blocking the reader for up to
 * two minutes. A helper process takes that wait; the pasteboard server then holds the data, so our
 * own read returns at once. Any helper failure falls through to that read.
 */
export async function settleMacClipboard(content: 'text' | 'content'): Promise<void> {
  if (process.platform !== 'darwin') {
    return
  }
  for (;;) {
    const joined = running.get(content)
    const code = await (joined ?? startSettleHelper(content))
    // The joined run may predate the copy this paste was pressed for.
    if (joined && code === EXIT_REPLACED) {
      continue
    }
    if (code === EXIT_REPLACED || code === EXIT_OWNER_TIMED_OUT) {
      throw new ClipboardUnresponsiveError()
    }
    return
  }
}

function startSettleHelper(content: 'text' | 'content'): Promise<number | null> {
  const run = runSettleHelper(content)
    .catch(() => null)
    .finally(() => running.delete(content))
  running.set(content, run)
  return run
}

function runSettleHelper(content: 'text' | 'content'): Promise<number | null> {
  return new Promise((resolve) => {
    const helper = spawnProcess({
      program: join(dirname(process.execPath), 'orca-keyboard-layout'),
      args: ['settle-pasteboard', content],
      stdio: ['ignore', 'pipe', 'ignore']
    })
    let settled = false
    const giveUp = (code: number | null) => (): void => {
      finish(code)
      helper.kill()
    }
    let timer = setTimeout(giveUp(null), HELPER_START_TIMEOUT_MS)
    const finish = (code: number | null): void => {
      settled = true
      clearTimeout(timer)
      resolve(code)
    }
    helper.stdout?.once('data', () => {
      if (settled) {
        return
      }
      clearTimeout(timer)
      timer = setTimeout(giveUp(EXIT_OWNER_TIMED_OUT), HELPER_MAX_WAIT_MS)
    })
    helper.stdout?.on('error', () => undefined)
    helper.once('error', () => finish(null))
    helper.once('exit', finish)
  })
}
