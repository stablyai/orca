import type { InputAck } from '#shared/terminal/input/numbered-input'
import { iterateTerminalInputChunks } from '#shared/terminal/input/terminal-input'
import { createRemoteRuntimeInputJournal } from '#shared/terminal/input/terminal-input-journal'
import { sendStream } from '../../usage/backend-port-client'

export const WAIT_LIMIT_MS = 30_000
// The terminal service confirms every 256 KiB, so a paste paced by this stays under the journal's limit.
const PASTE_WINDOW_CODE_UNITS = 512 * 1024
const RELOADED_WITH_WAITING_INPUT = 'orca.terminalInputWaitingAtReload'

type Journal = ReturnType<typeof createRemoteRuntimeInputJournal>
type Target = NonNullable<
  ReturnType<Parameters<typeof createRemoteRuntimeInputJournal>[0]['currentStream']>
>
type Terminal = {
  shell: string
  journal: Journal
  stream: Target | null
  sentThrough: number
  /** Paste pieces that wait for room. */
  paced: (() => void)[]
}

/** Ctrl+C and Escape, plain or as an encoded key; their caller acts on the shell having them. */
function isInterruptKey(data: string): boolean {
  return (
    data === '\x03' || data === '\x1b' || (data[0] === '\x1b' && /^\[[\d:;]+u$/.test(data.slice(1)))
  )
}

function makeRoom(terminal: Terminal): void {
  terminal.paced.splice(0).forEach((resume) => resume())
}

/** What was typed into each terminal and not yet confirmed by the terminal service, which outlives the backend. */
export class PtyInputJournals {
  private readonly terminals = new Map<string, Terminal>()
  private confirmNow = false

  constructor(
    private readonly isAttached: (id: string) => boolean,
    private readonly onLost: (id: string) => void
  ) {}

  has(id: string): boolean {
    return this.terminals.has(id)
  }

  /** Text was not sent, or was refused for now. */
  isWaiting(id: string): boolean {
    const terminal = this.terminals.get(id)
    return !!terminal && !terminal.stream && terminal.journal.hasUnacknowledgedInput()
  }

  /** Another shell drops what waited. An answer that names none leaves it: the next send is answered with the reason. */
  learn(id: string, shell: string | undefined): void {
    const existing = this.terminals.get(id)
    if (!shell) {
      if (!existing?.journal.hasUnacknowledgedInput()) {
        this.terminals.delete(id)
      }
      return
    }
    if (existing && existing.shell !== shell) {
      this.lose(id, existing)
    }
    if (existing) {
      existing.shell = shell
    } else {
      const journal = this.createJournal(id)
      this.terminals.set(id, { shell, journal, stream: null, sentThrough: 0, paced: [] })
    }
  }

  /** Sends what waits once the terminal is attached. */
  open(id: string): void {
    const terminal = this.terminals.get(id)
    if (!terminal || terminal.stream || !this.isAttached(id)) {
      return
    }
    if (this.tooOld(terminal)) {
      this.lose(id, terminal)
      return
    }
    const target = this.streamOf(id, terminal)
    terminal.stream = target
    // Confirmed at once: another outage must not count text the shell has as still waiting.
    this.confirmNow = true
    try {
      terminal.journal.resume(target.stream, target.endpoint)
    } finally {
      this.confirmNow = false
    }
  }

  write(id: string, data: string): void {
    this.send(id, data, false)
  }

  /** Settles once an interrupt has reached the shell. A paste piece only has to be kept, or later keys would pass it. */
  async writeAccepted(id: string, data: string): Promise<boolean> {
    const interrupt = isInterruptKey(data)
    const sent = this.send(id, data, interrupt)
    if (!sent) {
      return false
    }
    const { terminal, journal, seqs } = sent
    if (interrupt) {
      return terminal.journal === journal && journal.whenAcknowledged(seqs[0])
    }
    while (
      terminal.journal === journal &&
      terminal.stream &&
      journal.unacknowledgedCodeUnits() >= PASTE_WINDOW_CODE_UNITS
    ) {
      await new Promise<void>((resolve) => terminal.paced.push(resolve))
    }
    return terminal.journal === journal
  }

  acknowledge(id: string, ack: InputAck): void {
    const terminal = this.terminals.get(id)
    if (!terminal || ack.stream !== terminal.journal.sessionId || ack.shell !== terminal.shell) {
      return
    }
    if (ack.reason && ack.reason !== 'gap' && ack.reason !== 'not-ready') {
      this.lose(id, terminal)
      if (ack.reason === 'other-shell' || ack.reason === 'unsupported') {
        this.terminals.delete(id)
      }
      return
    }
    terminal.journal.acknowledge(ack.applied, 'applied')
    if (!ack.reason) {
      this.open(id)
    } else if (terminal.journal.hasUnacknowledgedInput()) {
      terminal.stream = null
      terminal.journal.acknowledge(ack.applied, 'resend')
    }
    makeRoom(terminal)
  }

  connectionLost(): void {
    for (const terminal of this.terminals.values()) {
      terminal.stream = null
      makeRoom(terminal)
    }
  }

  dropWaiting(id: string): void {
    const terminal = this.terminals.get(id)
    if (terminal && this.isWaiting(id)) {
      this.lose(id, terminal)
    }
  }

  ended(id: string): void {
    const terminal = this.terminals.get(id)
    if (terminal) {
      this.terminals.delete(id)
      terminal.stream = null
      terminal.journal.discard()
      makeRoom(terminal)
    }
  }

  /** A reload loses waiting text. The next page learns which terminals were waiting or marked. */
  rememberAtReload(markedIds: Iterable<string>): void {
    const ids = new Set(markedIds)
    for (const id of this.terminals.keys()) {
      if (this.isWaiting(id)) {
        ids.add(id)
      }
    }
    if (ids.size) {
      globalThis.sessionStorage?.setItem(RELOADED_WITH_WAITING_INPUT, JSON.stringify([...ids]))
    }
  }

  static takeLostAtReload(): string[] {
    const saved = globalThis.sessionStorage?.getItem(RELOADED_WITH_WAITING_INPUT)
    if (!saved) {
      return []
    }
    sessionStorage.removeItem(RELOADED_WITH_WAITING_INPUT)
    try {
      const ids: unknown = JSON.parse(saved)
      return Array.isArray(ids) ? ids.filter((id) => typeof id === 'string') : []
    } catch {
      return []
    }
  }

  private createJournal(id: string): Journal {
    const journal: Journal = createRemoteRuntimeInputJournal({
      currentStream: () => {
        const terminal = this.terminals.get(id)
        if (terminal?.journal !== journal) {
          return null
        }
        if (!terminal.stream) {
          if (this.tooOld(terminal)) {
            this.lose(id, terminal)
            return null
          }
          if (!this.isAttached(id)) {
            return null
          }
          terminal.stream = this.streamOf(id, terminal)
        }
        return terminal.stream
      },
      onOverBudget: () => {
        const terminal = this.terminals.get(id)
        if (terminal?.journal === journal) {
          this.lose(id, terminal)
        }
      },
      settleCumulative: true
    })
    return journal
  }

  private send(
    id: string,
    data: string,
    confirmNow: boolean
  ): { terminal: Terminal; journal: Journal; seqs: number[] } | null {
    const terminal = this.terminals.get(id)
    if (!terminal) {
      return null
    }
    if (!terminal.stream) {
      if (this.tooOld(terminal)) {
        this.lose(id, terminal)
        return null
      }
      if (!terminal.journal.hasUnacknowledgedInput()) {
        this.open(id)
      }
    }
    const { journal, stream } = terminal
    const endpoint = { handle: id, incarnationId: null }
    const segments = Array.from(iterateTerminalInputChunks(data), (text) => ({
      text,
      queryReply: false
    }))
    this.confirmNow = confirmNow
    let seqs: number[]
    try {
      seqs = journal.send(stream ? stream.stream : null, endpoint, segments)
    } finally {
      this.confirmNow = false
    }
    return { terminal, journal, seqs }
  }

  private tooOld(terminal: Terminal): boolean {
    const at = terminal.journal.oldestUnacknowledgedAt()
    return at !== undefined && Date.now() - at >= WAIT_LIMIT_MS
  }

  private lose(id: string, terminal: Terminal): void {
    const { journal } = terminal
    const lost = journal.hasUnacknowledgedInput()
    terminal.journal = this.createJournal(id)
    terminal.stream = null
    terminal.sentThrough = 0
    // Discard on a microtask because the journal arms its timer right after calling currentStream.
    queueMicrotask(() => journal.discard())
    makeRoom(terminal)
    if (lost) {
      this.onLost(id)
    }
  }

  private streamOf(id: string, terminal: Terminal): Target {
    const target: Target = {
      endpoint: { handle: id, incarnationId: null },
      stream: {
        inputLedgerId: () => terminal.shell,
        sendInput: (data, seq = 0) => {
          if (!this.isAttached(id) || terminal.stream !== target) {
            return false
          }
          const { shell, journal, sentThrough } = terminal
          const resumed =
            seq <= sentThrough ||
            (seq > 1 && ((this.confirmNow && seq === journal.lastSeq()) || journal.isAwaited(seq)))
          const p = { id, data, inputKind: 'driving', stream: journal.sessionId, shell, seq }
          try {
            if (sendStream({ t: 'pty', c: 'pty:write', p: resumed ? { ...p, resumed } : p })) {
              terminal.sentThrough = Math.max(sentThrough, seq)
              return true
            }
          } catch {
            // The port can close before its close event reaches this document.
          }
          terminal.stream = null
          return false
        }
      }
    }
    return target
  }
}
