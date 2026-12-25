import { getShortcutPlatform } from '@/lib/keyboard/shortcut-platform'
import { isWebClientLocation } from '@/app-shell/platform/web-client-location'

/** A macOS clipboard owner can take seconds to deliver a paste; keys typed meanwhile must still land after it. */
type PendingPaste = { onTurn: (() => void) | null; cancelled: boolean }
type HeldInput = { send: () => void }

export type TerminalPasteTurn = {
  /** Resolves once earlier pastes and their typing are written; false when Ctrl+C or a new shell dropped this paste. */
  ready: () => Promise<boolean>
  /** Sends the typing held behind this paste. */
  end: () => void
  /** Discards that typing: without its paste it could submit half a command. */
  drop: () => void
}

const queues = new WeakMap<object, (PendingPaste | HeldInput)[]>()
let terminalWritingPaste: object | null = null

const INTERRUPT_INPUTS = ['\x03', '\x1b[99;5u', '\x1b[99;5:1u']

function drain(terminal: object, queue: (PendingPaste | HeldInput)[]): void {
  for (let head = queue[0]; head; head = queue[0]) {
    if (!('send' in head)) {
      head.onTurn?.()
      return
    }
    queue.shift()
    try {
      head.send()
    } catch (error) {
      console.error('[terminal-paste] held typing failed', error)
    }
  }
  queues.delete(terminal)
}

export function pasteWaitsOutsideTheApp(): boolean {
  return getShortcutPlatform() === 'darwin' && !isWebClientLocation()
}

export function beginTerminalPaste(
  terminal: object,
  getPtyId: () => string | null = () => null
): TerminalPasteTurn {
  if (!pasteWaitsOutsideTheApp()) {
    return { ready: () => Promise.resolve(true), end: () => undefined, drop: () => undefined }
  }
  const ptyId = getPtyId()
  const paste: PendingPaste = { onTurn: null, cancelled: false }
  const queue = queues.get(terminal) ?? []
  queues.set(terminal, queue)
  queue.push(paste)
  const finish = (dropTyping: boolean): void => {
    const index = queue.indexOf(paste)
    if (index === -1) {
      return
    }
    const nextPaste = queue.findIndex((entry, at) => at > index && !('send' in entry))
    const typedAfter = (nextPaste === -1 ? queue.length : nextPaste) - index
    queue.splice(index, dropTyping ? typedAfter : 1)
    drain(terminal, queue)
  }
  return {
    ready: async () => {
      if (!paste.cancelled && queue[0] !== paste) {
        await new Promise<void>((resolve) => {
          paste.onTurn = resolve
        })
      }
      // A paste made before the first bind may follow the terminal onto the shell it gets.
      return !paste.cancelled && (ptyId === null || getPtyId() === ptyId)
    },
    end: () => finish(false),
    drop: () => finish(true)
  }
}

/** Sends typed input now, or after the paste the terminal is still waiting for. */
export function sendTypingBehindPaste(terminal: object, data: string, send: () => void): void {
  const queue = queues.get(terminal)
  if (!queue || terminalWritingPaste === terminal) {
    send()
    return
  }
  if (!INTERRUPT_INPUTS.includes(data)) {
    queue.push({ send })
    return
  }
  // Ctrl+C abandons the line, so nothing waiting for the clipboard may reach the prompt after it.
  queues.delete(terminal)
  for (const entry of queue.splice(0)) {
    if (!('send' in entry)) {
      entry.cancelled = true
      entry.onTurn?.()
    }
  }
  send()
}

/** xterm reports pasted text as typing; let the paste itself past its own hold. */
export function writePasteAheadOfHeldTyping(terminal: object, write: () => void): void {
  const previous = terminalWritingPaste
  terminalWritingPaste = terminal
  try {
    write()
  } finally {
    terminalWritingPaste = previous
  }
}
