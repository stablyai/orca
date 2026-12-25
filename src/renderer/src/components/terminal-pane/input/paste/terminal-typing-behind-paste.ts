import type { Terminal } from '@xterm/xterm'
import { getShortcutPlatform } from '@/lib/keyboard/shortcut-platform'
import { isWebClientLocation } from '@/app-shell/platform/web-client-location'

/** A macOS clipboard owner can take seconds to deliver a paste; keys typed meanwhile must still land after it. */
type PendingPaste = { onTurn: (() => void) | null; cancelled: boolean }
type HeldInput = { send: () => void }

export type TerminalPasteTurn = {
  /** Resolves once earlier pastes and their typing are written; false when Ctrl+C dropped this paste. */
  ready: () => Promise<boolean>
  /** Releases the typing held behind this paste. */
  end: () => void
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
    head.send()
  }
  queues.delete(terminal)
}

export function beginTerminalPaste(terminal: Terminal): TerminalPasteTurn {
  if (getShortcutPlatform() !== 'darwin' || isWebClientLocation()) {
    return { ready: () => Promise.resolve(true), end: () => undefined }
  }
  const paste: PendingPaste = { onTurn: null, cancelled: false }
  const queue = queues.get(terminal) ?? []
  queues.set(terminal, queue)
  queue.push(paste)
  return {
    ready: async () => {
      if (!paste.cancelled && queue[0] !== paste) {
        await new Promise<void>((resolve) => {
          paste.onTurn = resolve
        })
      }
      return !paste.cancelled
    },
    end: () => {
      const index = queue.indexOf(paste)
      if (index !== -1) {
        queue.splice(index, 1)
        drain(terminal, queue)
      }
    }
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
