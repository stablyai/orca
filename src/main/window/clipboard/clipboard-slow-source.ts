import { dirname, join } from 'node:path'
import { spawnProcess } from '@orca/process-host'
import { assertClipboardTextWithinLimitWithYield } from '../../../shared/clipboard/clipboard-text'
import type {
  ClipboardPasteContent,
  ReadClipboardPasteContentOptions
} from '../../../shared/clipboard/clipboard-paste-content'

/** Ordinary reads take under 1 ms, and at most about 115 ms on a busy Mac. */
const SLOW_READ_MS = 300
const QUICK_ANSWERS_TO_RECOVER = 5
const SLOW_SOURCE_MEMORY_MS = 10 * 60_000
const HELPER_START_TIMEOUT_MS = 100
const MAX_HELPERS = 8
const EXIT_USE_RECEIVED_TEXT = 3

let slowUntil = 0
let quickAnswers = 0

/** A macOS app can promise clipboard data and hold up its reader, here the main thread, while delivering it. */
export function noteClipboardRead(startedAt: number): void {
  if (process.platform === 'darwin' && performance.now() - startedAt > SLOW_READ_MS) {
    slowUntil = performance.now() + SLOW_SOURCE_MEMORY_MS
    quickAnswers = 0
  }
}

export function clipboardSourceIsSlow(): boolean {
  return performance.now() < slowUntil
}

type HelperAnswer = { code: number | null; text: string }
const running: Promise<HelperAnswer>[] = []

/**
 * Has a helper process wait for a slow clipboard source. Once delivered, the pasteboard server keeps
 * the data and Orca's own read returns at once: null asks the caller for that read, also when the
 * helper fails. If the clipboard moved on meanwhile, the answer is what this paste's own copy held.
 */
export async function awaitSlowClipboardSource(
  options: ReadClipboardPasteContentOptions
): Promise<ClipboardPasteContent | null> {
  const startedAt = performance.now()
  // Only a held-down Cmd+V gets this far; sharing bounds the processes it starts.
  const shared = running.length < MAX_HELPERS ? undefined : running.at(-1)
  const answer = await (shared ?? startHelper(options.maxBytes))
  noteClipboardRead(startedAt)
  if (performance.now() - startedAt <= SLOW_READ_MS && ++quickAnswers >= QUICK_ANSWERS_TO_RECOVER) {
    slowUntil = 0
  }
  if (answer.code !== EXIT_USE_RECEIVED_TEXT) {
    return null
  }
  const text = await assertClipboardTextWithinLimitWithYield(answer.text, options)
  return { text, filePaths: [], linkHtml: '', hasImage: false, nothingElseToPaste: true }
}

function startHelper(maxBytes = Number.MAX_SAFE_INTEGER): Promise<HelperAnswer> {
  const run = runHelper(maxBytes)
    .catch(() => ({ code: null, text: '' }))
    .finally(() => running.splice(running.indexOf(run), 1))
  running.push(run)
  return run
}

function runHelper(maxBytes: number): Promise<HelperAnswer> {
  return new Promise((resolve) => {
    const helper = spawnProcess({
      program: join(dirname(process.execPath), 'orca-keyboard-layout'),
      args: ['settle-pasteboard', String(maxBytes)],
      stdio: ['ignore', 'pipe', 'ignore']
    })
    const output: Buffer[] = []
    const finish = (code: number | null): void => {
      clearTimeout(startTimer)
      // The first byte only says the helper is running.
      resolve({ code, text: Buffer.concat(output).subarray(1).toString('utf8') })
    }
    const startTimer = setTimeout(() => {
      finish(null)
      helper.kill()
    }, HELPER_START_TIMEOUT_MS)
    helper.stdout?.on('data', (chunk: Buffer) => {
      clearTimeout(startTimer)
      output.push(chunk)
    })
    helper.stdout?.on('error', () => undefined)
    helper.once('error', () => finish(null))
    helper.once('close', finish)
  })
}
