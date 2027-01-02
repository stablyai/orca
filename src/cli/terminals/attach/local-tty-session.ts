import { writeSync } from 'node:fs'
import { constants } from 'node:os'
import { RESET_KITTY_KEYBOARD_PROTOCOL } from '#shared/terminal/protocol/input-modes/terminal-mode-reset-profiles'

const ENTER = '\u001b[?1049h\u001b[H\u001b[2J'
// Undo every mode the attached program may have turned on in this terminal.
export const ATTACHED_MODES_RESET = [
  '\u001b[?1000l\u001b[?1002l\u001b[?1003l\u001b[?1005l\u001b[?1006l\u001b[?1015l\u001b[?1016l',
  '\u001b[?2004l',
  '\u001b[?1004l',
  '\u001b[?1l\u001b>',
  RESET_KITTY_KEYBOARD_PROTOCOL,
  '\u001b[>4;0m',
  '\u001b[r',
  '\u001b[0m',
  '\u001b[?7h',
  '\u001b[?25h'
].join('')
// Some hosts (xterm.js) swap Kitty flags on every ?1049 switch, so a program's nested ?1049h banks its flags as the caller's.
const RESTORE = `${ATTACHED_MODES_RESET}\u001b[?1049l${RESET_KITTY_KEYBOARD_PROTOCOL}`

const EXIT_SIGNALS: readonly NodeJS.Signals[] =
  process.platform === 'win32' ? ['SIGINT', 'SIGBREAK', 'SIGHUP'] : ['SIGINT', 'SIGTERM', 'SIGHUP']

/** Raw mode plus an alternate screen, restored exactly once on detach, error, signal or process exit. */
export class LocalTtySession {
  private active = false
  private readonly onSignal = (signal: NodeJS.Signals): void => {
    this.restore(true)
    process.exit(128 + (constants.signals[signal] ?? 1))
  }
  private readonly onExit = (): void => this.restore(true)

  enter(): void {
    this.active = true
    process.once('exit', this.onExit)
    for (const signal of EXIT_SIGNALS) {
      process.once(signal, this.onSignal)
    }
    // Reading starts when the caller adds its `data` listener, so no keystroke is dropped unread.
    process.stdin.setRawMode(true)
    process.stdout.write(ENTER)
  }

  /** `sync` when the process is about to exit; Windows TTY writes are otherwise asynchronous. */
  restore(sync = false): void {
    if (!this.active) {
      return
    }
    this.active = false
    process.removeListener('exit', this.onExit)
    for (const signal of EXIT_SIGNALS) {
      process.removeListener(signal, this.onSignal)
    }
    try {
      process.stdin.setRawMode(false)
    } catch {
      // stdin already closed; the terminal discipline went with it.
    }
    process.stdin.pause()
    try {
      if (sync) {
        writeSync(process.stdout.fd, RESTORE)
      } else {
        process.stdout.write(RESTORE)
      }
    } catch {
      // stdout is gone (the terminal closed); nothing is left to restore.
    }
  }
}
