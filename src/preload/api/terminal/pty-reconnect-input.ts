import { CLIPBOARD_TEXT_MEASURE_YIELD_CODE_UNITS } from '#shared/clipboard/clipboard-text'
import { iterateTerminalInputChunks } from '#shared/terminal/input/terminal-input'
import {
  BRACKETED_PASTE_START,
  BRACKETED_PASTE_END
} from '#shared/terminal/input/terminal-bracketed-paste-text'
import { sendStream } from '../../usage/backend-port-client'

type Hold = {
  pending: string
  sending?: { chunks: Iterator<string>; length: number; seq: number }
  timeout: ReturnType<typeof setTimeout>
}

type Shell = {
  incarnationId: string
  awaitingAttach: boolean
  lost: boolean
  interruptedAt?: number
  hold?: Hold
}

const MAX_HELD = 4 * CLIPBOARD_TEXT_MEASURE_YIELD_CODE_UNITS

// Match the pane's interrupted-line guard if a drain fails after the pane has already rebound.
function dropInterruptedSuffix(shell: Shell | undefined, data: string): boolean {
  if (shell?.interruptedAt === undefined) {
    return false
  }
  const now = Date.now()
  const drop = now - shell.interruptedAt < 700
  shell.interruptedAt =
    drop && !data.endsWith('\r') && !data.endsWith('\n') && !data.endsWith('\x03') ? now : undefined
  return drop
}

/** One document owns the gap, across any number of failed restarts and pane remounts. */
export function createReconnectInput(report: (id: string) => void) {
  const shells = new Map<string, Shell>()
  const listeners = new Set<(id: string) => void>()
  let open = false
  let generation = 0
  // Keep late receipts for abandoned batches separate from ordinary per-burst sequence numbers.
  let sequence = Number.MAX_SAFE_INTEGER

  function discard(id: string, shell: Shell): void {
    const hold = shell.hold
    if (hold) {
      clearTimeout(hold.timeout)
      shell.hold = undefined
    }
    if (!shell.lost) {
      shell.lost = !open || shell.awaitingAttach
      if (!shell.lost) {
        shell.interruptedAt = Date.now()
      }
      report(id)
    }
  }

  function forget(id: string, incarnationId?: string): void {
    const shell = shells.get(id)
    if (!shell || (incarnationId && shell.incarnationId !== incarnationId)) {
      return
    }
    shells.delete(id)
    if (shell.hold) {
      discard(id, shell)
    }
  }

  function drain(id: string, shell: Shell): void {
    const hold = shell.hold
    if (!hold || !open || shell.awaitingAttach) {
      return
    }
    if (!hold.sending) {
      if (!hold.pending) {
        clearTimeout(hold.timeout)
        shell.hold = undefined
        return
      }
      const batch = hold.pending
      // A remount can retire the producer between a bracketed paste's opening and closing chunks.
      if (batch.lastIndexOf(BRACKETED_PASTE_START) > batch.lastIndexOf(BRACKETED_PASTE_END)) {
        discard(id, shell)
        return
      }
      hold.pending = ''
      hold.sending = { chunks: iterateTerminalInputChunks(batch), length: batch.length, seq: 0 }
    }
    const sending = hold.sending
    const next = sending.chunks.next()
    if (next.done) {
      hold.sending = undefined
      drain(id, shell)
      return
    }
    sending.seq = sequence--
    try {
      if (
        sendStream({
          t: 'pty',
          c: 'pty:write',
          p: {
            id,
            data: next.value,
            inputKind: 'driving',
            seq: sending.seq,
            expectedIncarnationId: shell.incarnationId
          }
        })
      ) {
        return
      }
    } catch {
      // Never retry bytes that may already be in the socket.
    }
    discard(id, shell)
  }

  return {
    onRestored(listener: (id: string) => void) {
      listeners.add(listener)
      return () => {
        listeners.delete(listener)
      }
    },
    disconnected(unconfirmed: Iterable<string>) {
      open = false
      generation++
      for (const id of unconfirmed) {
        const shell = shells.get(id)
        if (shell) {
          discard(id, shell)
        } else {
          report(id)
        }
      }
      for (const [id, shell] of shells) {
        if (shell.hold?.sending) {
          discard(id, shell)
        }
      }
    },
    connected(restarted: boolean) {
      open = true
      for (const [id, shell] of shells) {
        if (restarted) {
          shell.awaitingAttach = true
        } else if (!shell.awaitingAttach) {
          shell.lost = false
          drain(id, shell)
        }
      }
    },
    observe<T>(
      reply: Promise<T>,
      terminal: (value: T) => { id: string; incarnationId?: string } | undefined
    ) {
      const started = generation
      return reply.then((value) => {
        const result = terminal(value)
        if (!result || started !== generation) {
          return value
        }
        const { id, incarnationId } = result
        const shell = shells.get(id)
        if (!incarnationId || shell?.incarnationId !== incarnationId) {
          forget(id)
          if (incarnationId) {
            shells.set(id, { incarnationId, awaitingAttach: false, lost: false })
          }
        } else if (open && shell.awaitingAttach) {
          shell.awaitingAttach = false
          if (!shell.lost) {
            listeners.forEach((listener) => listener(id))
            drain(id, shell)
          }
          shell.lost = false
        }
        return value
      })
    },
    forget,
    settled(id: string, seq: number, ok: boolean) {
      const shell = shells.get(id)
      if (shell && shell.hold?.sending?.seq === seq) {
        if (ok) {
          drain(id, shell)
        } else {
          discard(id, shell)
        }
        return true
      }
      return false
    },
    hasHold(id: string) {
      return !!shells.get(id)?.hold
    },
    tryHold(id: string, data: string): boolean | undefined {
      const shell = shells.get(id)
      if (open && !shell?.hold && !shell?.awaitingAttach) {
        return dropInterruptedSuffix(shell, data) ? false : undefined
      }
      if (!shell) {
        report(id)
        return false
      }
      if (shell.lost || !data) {
        return false
      }
      const hold = (shell.hold ??= {
        pending: '',
        timeout: setTimeout(() => {
          if (shell.awaitingAttach) {
            forget(id)
          } else {
            discard(id, shell)
          }
        }, 30_000)
      })
      // An interrupt during the gap supersedes all unsent text.
      if (data === '\x03') {
        hold.pending = ''
      }
      if (hold.pending.length + data.length + (hold.sending?.length ?? 0) > MAX_HELD) {
        discard(id, shell)
        return false
      }
      hold.pending += data
      return true
    }
  }
}
