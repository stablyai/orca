import { dirname, join } from 'node:path'
import { spawnProcess } from '@orca/process-host'
import { ClipboardUnresponsiveError } from '../../../shared/clipboard/clipboard-text'

const HELPER_START_TIMEOUT_MS = 250
/** Past AppKit's own two-minute limit for one owner. */
const HELPER_MAX_WAIT_MS = 130_000
const EXIT_REPLACED = 3
const EXIT_OWNER_TIMED_OUT = 4

/** Each paste reads for itself, so none can pick up a copy made after it; only a held-down Cmd+V shares. */
const MAX_HELPERS = 8
const running: Promise<number | null>[] = []

/**
 * macOS apps can promise clipboard data and deliver it on first read, blocking the reader for up to
 * two minutes. A helper process takes that wait; the pasteboard server then holds the data, so our
 * own read returns at once. Any helper failure falls through to that read.
 */
export async function settleMacClipboard(content: 'text' | 'content'): Promise<void> {
  if (process.platform !== 'darwin') {
    return
  }
  const latest = running.length < MAX_HELPERS ? undefined : running.at(-1)
  const code = await (latest ?? startSettleHelper(content))
  if (code === EXIT_REPLACED || code === EXIT_OWNER_TIMED_OUT) {
    throw new ClipboardUnresponsiveError()
  }
}

function startSettleHelper(content: 'text' | 'content'): Promise<number | null> {
  const run = runSettleHelper(content)
    .catch(() => null)
    .finally(() => running.splice(running.indexOf(run), 1))
  running.push(run)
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
