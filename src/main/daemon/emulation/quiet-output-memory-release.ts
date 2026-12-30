declare const __ORCA_BUN_AOT__: boolean | undefined

const QUIET_WINDOW_MS = 8_000
// Below this the terminal is only redrawing a prompt or spinner.
const QUIET_WINDOW_MAX_CHARS = 64 * 1024
const MIN_OUTPUT_CHARS = 1024 * 1024

let isEnabled = false
let parsedChars = 0
let windowStartChars = 0
let timer: ReturnType<typeof setTimeout> | null = null

declare const Bun: { shrink?: () => void } | undefined

/** For the terminal daemon: once heavy output goes quiet, drops the freed heap and JIT code that Bun keeps. */
export function releaseMemoryAfterHeavyOutput(): void {
  isEnabled = typeof __ORCA_BUN_AOT__ === 'boolean' && __ORCA_BUN_AOT__
}

export function noteParsedOutput(chars: number): void {
  if (!isEnabled) {
    return
  }
  parsedChars += chars
  if (timer === null && parsedChars >= MIN_OUTPUT_CHARS) {
    startWindow()
  }
}

function startWindow(): void {
  windowStartChars = parsedChars
  timer = setTimeout(endWindow, QUIET_WINDOW_MS)
  timer.unref()
}

function endWindow(): void {
  if (parsedChars - windowStartChars > QUIET_WINDOW_MAX_CHARS) {
    startWindow()
    return
  }
  timer = null
  parsedChars = 0
  // oxlint-disable-next-line unicorn/no-typeof-undefined -- Bun is an optional runtime global; direct access avoids tainting globalThis for Bun AOT --trim.
  if (typeof Bun !== 'undefined' && typeof Bun.shrink === 'function') {
    Bun.shrink()
  }
}
