import type { InputAck } from '#shared/terminal/input/numbered-input'
import { iterateTerminalInputChunks } from '#shared/terminal/input/terminal-input'
import { createRemoteRuntimeInputJournal } from '#shared/terminal/input/terminal-input-journal'
import { sendStream } from '../../usage/backend-port-client'

const WAIT_LIMIT_MS = 30_000
const RELOADED_WITH_WAITING_INPUT = 'orca.terminalInputWaitingAtReload'

type Journal = ReturnType<typeof createRemoteRuntimeInputJournal>
type Target = NonNullable<
  ReturnType<Parameters<typeof createRemoteRuntimeInputJournal>[0]['currentStream']>
>
type Terminal = {
  shell: string
  journal: Journal
  stream: Target | null
  attached: boolean
  reopenable: boolean
  sentThrough: number
}

/** What was typed into each terminal and not yet confirmed by the terminal service, which outlives the backend. */
export class PtyInputJournals {
  private readonly terminals = new Map<string, Terminal>()
  private confirmNow = false

  constructor(
    private readonly isOpen: () => boolean,
    private readonly onLost: (id: string, attached: boolean) => void
  ) {}

  has(id: string): boolean {
    return this.terminals.has(id)
  }

  isAttached(id: string): boolean {
    return this.terminals.get(id)?.attached ?? false
  }

  /** Text waits behind a closed, unattached or temporarily refused stream. */
  isWaiting(id: string): boolean {
    const terminal = this.terminals.get(id)
    return !!terminal && !terminal.stream && terminal.journal.hasUnacknowledgedInput()
  }

  /** Every start or attach names the shell. Same shell opens; another drops what waited. */
  learn(id: string, shell: string | undefined): void {
    const existing = this.terminals.get(id)
    if (!shell) {
      if (existing) {
        this.lose(id, existing)
        this.terminals.delete(id)
      }
      return
    }
    const open = this.isOpen()
    if (!existing) {
      const terminal: Terminal = {
        shell,
        journal: this.createJournal(id, () => terminal),
        stream: null,
        attached: open,
        reopenable: !open,
        sentThrough: 0
      }
      if (open) {
        terminal.stream = this.streamOf(id, terminal)
      }
      this.terminals.set(id, terminal)
      return
    }
    if (existing.shell !== shell) {
      this.lose(id, existing)
      existing.shell = shell
    }
    existing.attached = open
    existing.reopenable = !open
    if (open && !existing.stream) {
      this.open(id, existing)
    }
  }

  write(id: string, data: string): void {
    this.send(id, data, false)
  }

  async writeAccepted(id: string, data: string): Promise<boolean> {
    const sent = this.send(id, data, true)
    if (!sent || sent.terminal.journal !== sent.journal) {
      return false
    }
    const lastSeq = sent.seqs.at(-1)
    return lastSeq === undefined ? true : sent.journal.whenAcknowledged(lastSeq)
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
    if (ack.reason) {
      terminal.journal.acknowledge(ack.applied, 'applied')
      if (terminal.journal.hasUnacknowledgedInput()) {
        terminal.stream = null
        terminal.journal.acknowledge(ack.applied, 'resend')
      }
      return
    }
    terminal.journal.acknowledge(ack.applied, 'applied')
    if (!terminal.stream && terminal.attached && this.isOpen()) {
      this.open(id, terminal)
    }
  }

  connectionLost(): void {
    for (const [id, terminal] of this.terminals) {
      if (!terminal.attached && !terminal.journal.hasUnacknowledgedInput()) {
        this.ended(id)
      } else {
        terminal.reopenable = terminal.attached
        terminal.attached = false
        terminal.stream = null
      }
    }
  }

  connectionOpened(restarted: boolean): void {
    for (const [id, terminal] of this.terminals) {
      if (restarted) {
        terminal.attached = false
        terminal.reopenable = false
        terminal.stream = null
      } else if (terminal.reopenable) {
        terminal.reopenable = false
        terminal.attached = true
        if (!terminal.stream) {
          this.open(id, terminal)
        }
      }
    }
  }

  dropWaiting(id: string): void {
    const terminal = this.terminals.get(id)
    if (terminal?.journal.hasUnacknowledgedInput()) {
      this.lose(id, terminal)
    }
  }

  ended(id: string): void {
    const terminal = this.terminals.get(id)
    if (terminal) {
      this.terminals.delete(id)
      terminal.stream = null
      terminal.journal.discard()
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

  private createJournal(id: string, terminalOf: () => Terminal): Journal {
    const journal: Journal = createRemoteRuntimeInputJournal({
      currentStream: () => {
        const terminal = terminalOf()
        if (this.terminals.get(id) !== terminal || terminal.journal !== journal) {
          return null
        }
        if (!terminal.stream) {
          if (this.tooOld(terminal)) {
            this.lose(id, terminal)
            return null
          }
          if (!terminal.attached || !this.isOpen()) {
            return null
          }
          terminal.stream = this.streamOf(id, terminal)
        }
        return terminal.stream
      },
      onOverBudget: () => {
        const terminal = terminalOf()
        if (terminal.journal === journal) {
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
      if (terminal.attached && this.isOpen() && !terminal.journal.hasUnacknowledgedInput()) {
        terminal.stream = this.streamOf(id, terminal)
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

  private open(id: string, terminal: Terminal): void {
    if (this.tooOld(terminal)) {
      this.lose(id, terminal)
      return
    }
    const target = this.streamOf(id, terminal)
    terminal.stream = target
    terminal.journal.resume(target.stream, target.endpoint)
  }

  private tooOld(terminal: Terminal): boolean {
    const at = terminal.journal.oldestUnacknowledgedAt()
    return at !== undefined && Date.now() - at >= WAIT_LIMIT_MS
  }

  private lose(id: string, terminal: Terminal): void {
    if (this.terminals.get(id) !== terminal) {
      return
    }
    const { journal, attached } = terminal
    const lost = journal.hasUnacknowledgedInput()
    terminal.journal = this.createJournal(id, () => terminal)
    terminal.stream = null
    terminal.sentThrough = 0
    // Discard on a microtask because the journal arms its timer right after calling currentStream.
    queueMicrotask(() => journal.discard())
    if (lost) {
      this.onLost(id, attached)
    }
  }

  private streamOf(id: string, terminal: Terminal): Target {
    const target: Target = {
      endpoint: { handle: id, incarnationId: null },
      stream: {
        inputLedgerId: () => terminal.shell,
        sendInput: (data, seq = 0) => {
          if (
            !terminal.attached ||
            !this.isOpen() ||
            this.terminals.get(id) !== terminal ||
            terminal.stream !== target
          ) {
            return false
          }
          const { shell, journal, sentThrough } = terminal
          const resumed =
            seq <= sentThrough || (seq > 1 && (this.confirmNow || journal.isAwaited(seq)))
          const p = { id, data, inputKind: 'driving', stream: journal.sessionId, shell, seq }
          terminal.sentThrough = Math.max(sentThrough, seq)
          try {
            if (sendStream({ t: 'pty', c: 'pty:write', p: resumed ? { ...p, resumed } : p })) {
              return true
            }
            terminal.sentThrough = sentThrough
          } catch {
            // The port can close before its close event reaches this document.
            terminal.sentThrough = sentThrough
          }
          terminal.stream = null
          return false
        }
      }
    }
    return target
  }
}
