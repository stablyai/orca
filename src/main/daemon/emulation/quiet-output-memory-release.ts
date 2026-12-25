declare const __ORCA_DAEMON_JIT__: boolean | undefined

const QUIET_WINDOW_MS = 8_000
// Below this the terminal is only redrawing a prompt or spinner.
const QUIET_WINDOW_MAX_CHARS = 64 * 1024
const MIN_OUTPUT_CHARS = 1024 * 1024

let parsedChars = 0
let windowStartChars = 0
let timer: ReturnType<typeof setTimeout> | null = null

type BunMemory = { shrink?: () => void }

/** After heavy output goes quiet, drops the JIT code and freed heap that Bun otherwise keeps. */
export function noteParsedOutput(chars: number): void {
  if (typeof __ORCA_DAEMON_JIT__ !== 'boolean' || !__ORCA_DAEMON_JIT__) {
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
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only read behind optional calls.
  ;(globalThis as { Bun?: BunMemory }).Bun?.shrink?.()
}
