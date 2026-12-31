import { ipcRenderer } from 'electron'
import type { InputAck } from '#shared/terminal/input/numbered-input'
import { iterateTerminalInputChunks } from '#shared/terminal/input/terminal-input'
import { createRemoteRuntimeInputJournal } from '#shared/terminal/input/terminal-input-journal'
import type { TerminalInputAfterRestartProps } from '#shared/telemetry/schemas/telemetry-terminal-input-event-schemas'
import { sendStream } from '../../usage/backend-port-client'

const WAIT_LIMIT_MS = 30_000
// The terminal service confirms every 256 KiB, so a paste paced by this never outruns the journal.
const PASTE_WINDOW_CODE_UNITS = 512 * 1024
const RELOADED_WITH_WAITING_INPUT = 'orca.terminalInputWaitingAtReload'

type Journal = ReturnType<typeof createRemoteRuntimeInputJournal>
type Target = NonNullable<
  ReturnType<Parameters<typeof createRemoteRuntimeInputJournal>[0]['currentStream']>
>
type Line = {
  shell: string
  journal: Journal
  target: Target
  sentThrough: number
  /** Sent before a close or a phone's control: never sent again. */
  sentOnceThrough: number
  confirmed: number
  /** The last key while it is unconfirmed and was sent once: only then does "unknown" prove it unwritten. */
  last?: { seq: number; text: string }
  /** The backend refused a key; nothing follows it while the journal's resend is due. */
  held: boolean
  /** A key was refused, and not everything is confirmed since. */
  refused: boolean
  endsLine: boolean
  /** Text waited through a lost connection, until it is confirmed or dropped. */
  interrupted: boolean
  expiry?: ReturnType<typeof setTimeout>
  progress: (() => void)[]
}

export function endsLine(data: string): boolean {
  return data.endsWith('\r') || data.endsWith('\n') || data.endsWith('\x03')
}

/** What was typed into each terminal and not yet confirmed by the terminal service, which outlives the backend. */
export class PtyInputJournals {
  /** The shell of each terminal whose service numbers input. */
  private readonly shells = new Map<string, string>()
  private readonly lines = new Map<string, Line>()
  private outcome = { restarted: false, delivered: 0, dropped: 0 }

  constructor(
    private readonly isOpen: () => boolean,
    private readonly onLost: (id: string, endsLine: boolean) => void
  ) {}

  has(id: string): boolean {
    return this.shells.has(id)
  }

  /** Every start or attach names the shell. What waits for another one never reaches it. */
  learn(id: string, shell: string | undefined): void {
    const line = this.lines.get(id)
    if (line && line.shell !== shell) {
      this.lose(id, line)
    }
    if (shell) {
      this.shells.set(id, shell)
    } else {
      this.shells.delete(id)
    }
  }

  /** Text a verified write must not overtake, also while it is on its way again. */
  mustGoFirst(id: string): boolean {
    const line = this.lines.get(id)
    return !!line && (line.interrupted || line.refused || this.isWaiting(id))
  }

  /** Text this window still has to send. */
  private isWaiting(id: string): boolean {
    const line = this.lines.get(id)
    return !!line && (!this.isOpen() || line.held) && line.journal.hasUnacknowledgedInput()
  }

  private start(id: string, shell: string): Line {
    const line: Line = {
      shell,
      journal: createRemoteRuntimeInputJournal({
        currentStream: () => {
          line.held = false
          return this.isOpen() ? line.target : null
        },
        onOverBudget: () => this.lose(id, line)
      }),
      target: this.targetOf(id, () => line),
      sentThrough: 0,
      sentOnceThrough: 0,
      confirmed: 0,
      held: false,
      refused: false,
      endsLine: false,
      interrupted: false,
      progress: []
    }
    this.lines.set(id, line)
    return line
  }

  write(id: string, data: string): void {
    const shell = this.shells.get(id)
    if (!shell) {
      return
    }
    const line = this.lines.get(id) ?? this.start(id, shell)
    line.endsLine = endsLine(data)
    line.interrupted ||= !this.isOpen()
    line.journal.send(
      line.target.stream,
      line.target.endpoint,
      Array.from(iterateTerminalInputChunks(data), (text) => ({ text, queryReply: false }))
    )
    if (this.lines.get(id) === line) {
      this.armExpiry(id, line)
    } else {
      // Over the limit: this key goes with the rest, and the journal must not wait for it.
      line.journal.discard()
    }
  }

  /** Settles once the text is kept for the terminal; a long paste also waits for earlier parts to arrive. */
  async writeAccepted(id: string, data: string): Promise<boolean> {
    this.write(id, data)
    const line = this.lines.get(id)
    while (
      line &&
      this.isOpen() &&
      this.lines.get(id) === line &&
      line.journal.unacknowledgedCodeUnits() > PASTE_WINDOW_CODE_UNITS
    ) {
      await new Promise<void>((resolve) => line.progress.push(resolve))
    }
    return this.lines.has(id)
  }

  acknowledge(id: string, ack: InputAck): void {
    const line = this.lines.get(id)
    if (!line || ack.stream !== line.journal.sessionId || ack.shell !== line.shell) {
      return
    }
    if (ack.reason === 'paused') {
      // A phone has control. A key it refuses is not announced; text from a lost connection is.
      this.drop(id, line, line.interrupted)
      return
    }
    if (ack.reason && ack.reason !== 'gap' && ack.reason !== 'not-ready') {
      if (ack.reason === 'other-shell' || ack.reason === 'unsupported') {
        this.shells.delete(id)
      }
      if (ack.reason !== 'unknown' || !this.restartStream(id, line)) {
        this.lose(id, line)
      }
      return
    }
    const progressed = ack.applied > line.confirmed
    const refused = ack.reason === 'not-ready' || (!!ack.reason && ack.applied >= line.confirmed)
    if (progressed) {
      if (line.held) {
        // A new target makes the resume below send again, also when nothing was typed meanwhile.
        line.target = this.targetOf(id, () => line)
      }
      line.confirmed = ack.applied
      clearTimeout(line.expiry)
      line.expiry = undefined
      // Progress cancels the journal's resend.
      line.held = false
    }
    line.journal.acknowledge(ack.applied, 'applied')
    if (!line.journal.hasUnacknowledgedInput()) {
      line.last = undefined
      line.refused = false
      this.settle(line, 'delivered')
      if (!this.shells.has(id)) {
        this.forget(id)
      }
    } else if (refused) {
      line.held = true
      line.refused = true
      line.journal.acknowledge(ack.applied, 'resend')
    } else if (progressed) {
      line.journal.resume(line.target.stream, line.target.endpoint)
    }
    this.armExpiry(id, line)
    if (progressed) {
      this.wake(line)
    }
  }

  connectionLost(): void {
    for (const line of this.lines.values()) {
      line.interrupted ||= line.journal.hasUnacknowledgedInput()
      this.wake(line)
    }
  }

  connectionOpened(restarted: boolean): void {
    this.outcome.restarted ||= restarted
    for (const [id, line] of this.lines) {
      line.held = false
      line.target = this.targetOf(id, () => line)
      line.journal.resume(line.target.stream, line.target.endpoint)
    }
    this.report()
    void this.forgetGone().catch(() => {})
  }

  /** A terminal that ended while nobody listened sends no exit. One question at a time; a backend restart ends the round. */
  private async forgetGone(): Promise<void> {
    for (const [id, shell] of this.shells) {
      const alive: unknown = await ipcRenderer.invoke('pty:hasPty', { id })
      if (alive === false && this.shells.get(id) === shell) {
        this.learn(id, undefined)
      }
    }
  }

  ended(id: string): void {
    this.forgetWaiting(id, true)
    this.forget(id)
    this.shells.delete(id)
  }

  /** Another window shows the terminal now. A key on its way keeps its line until it is answered or expires. */
  movedAway(id: string): void {
    this.shells.delete(id)
    this.forgetWaiting(id, true)
    if (!this.lines.get(id)?.journal.hasUnacknowledgedInput()) {
      this.forget(id)
    }
  }

  /** What is still unconfirmed is dropped without a notice. */
  private forget(id: string): void {
    const line = this.lines.get(id)
    if (line) {
      this.lines.delete(id)
      clearTimeout(line.expiry)
      line.journal.discard()
      this.settle(line, 'dropped')
      this.wake(line)
    }
  }

  /** The terminal closes or a phone took control: what waits is dropped, what was sent is not sent again. */
  letGo(id: string, announce?: boolean): void {
    const line = this.lines.get(id)
    if (line) {
      line.sentOnceThrough = line.sentThrough
      this.forgetWaiting(id, announce)
    }
  }

  private forgetWaiting(id: string, announce?: boolean): void {
    const line = this.lines.get(id)
    if (line && this.isWaiting(id)) {
      this.drop(id, line, announce ?? line.interrupted)
    }
  }

  private drop(id: string, line: Line, announce: boolean): void {
    if (announce) {
      this.lose(id, line)
    } else {
      this.forget(id)
    }
  }

  /** A reload loses the text. The next page learns only which terminals were waiting. */
  rememberAtReload(): void {
    const waiting = [...this.lines.keys()].filter((id) => this.mustGoFirst(id))
    if (waiting.length) {
      sessionStorage.setItem(RELOADED_WITH_WAITING_INPUT, JSON.stringify(waiting))
    }
  }

  static takeLostAtReload(): string[] {
    const saved = globalThis.sessionStorage?.getItem(RELOADED_WITH_WAITING_INPUT)
    if (!saved) {
      return []
    }
    sessionStorage.removeItem(RELOADED_WITH_WAITING_INPUT)
    const ids: unknown = JSON.parse(saved)
    return Array.isArray(ids) ? ids.filter((id) => typeof id === 'string') : []
  }

  /** A new target per connection: the journal sends what is unconfirmed once on each. */
  private targetOf(id: string, lineOf: () => Line): Target {
    return {
      endpoint: { handle: id, incarnationId: null },
      stream: {
        inputLedgerId: () => lineOf().shell,
        sendInput: (data, seq = 0) => {
          const line = lineOf()
          if (!this.isOpen() || line.held || this.lines.get(id) !== line) {
            return false
          }
          const { shell, journal, sentThrough } = line
          if (seq <= line.sentOnceThrough) {
            // Not at once: the journal sets its next timer after this call.
            queueMicrotask(() => this.lose(id, line))
            return false
          }
          const resumed = seq <= sentThrough
          const p = { id, data, inputKind: 'driving', stream: journal.sessionId, shell, seq }
          line.last = resumed ? undefined : { seq, text: data }
          line.sentThrough = Math.max(sentThrough, seq)
          try {
            if (sendStream({ t: 'pty', c: 'pty:write', p: resumed ? { ...p, resumed } : p })) {
              return true
            }
            line.sentThrough = sentThrough
          } catch {
            // The port can close before its close event reaches this document.
          }
          return false
        }
      }
    }
  }

  /** The service does not know this stream. If only one new key was on its way, that key was not written. */
  private restartStream(id: string, line: Line): boolean {
    const { last } = line
    if (
      !this.shells.has(id) ||
      !last ||
      last.seq === 1 ||
      last.seq <= line.sentOnceThrough ||
      last.seq !== line.confirmed + 1 ||
      last.seq !== line.sentThrough
    ) {
      return false
    }
    this.lines.delete(id)
    clearTimeout(line.expiry)
    line.journal.discard()
    const next = this.start(id, line.shell)
    next.interrupted = line.interrupted
    next.refused = true
    this.write(id, last.text)
    return true
  }

  private armExpiry(id: string, line: Line): void {
    if (!line.expiry && line.journal.hasUnacknowledgedInput()) {
      line.expiry = setTimeout(() => this.lose(id, line), WAIT_LIMIT_MS)
    }
  }

  private lose(id: string, line: Line): void {
    if (this.lines.get(id) === line) {
      const lost = line.journal.hasUnacknowledgedInput()
      this.forget(id)
      if (lost) {
        this.onLost(id, line.endsLine)
      }
    }
  }

  private wake(line: Line): void {
    line.progress.splice(0).forEach((resume) => resume())
  }

  private settle(line: Line, how: 'delivered' | 'dropped'): void {
    if (line.interrupted) {
      line.interrupted = false
      this.outcome[how]++
      this.report()
    }
  }

  /** One event per backend restart, once no text is left waiting. */
  private report(): void {
    const { restarted, delivered, dropped } = this.outcome
    if (!this.isOpen() || [...this.lines.values()].some((line) => line.interrupted)) {
      return
    }
    this.outcome = { restarted: false, delivered: 0, dropped: 0 }
    if (restarted && delivered + dropped) {
      const props: TerminalInputAfterRestartProps = {
        outcome: dropped ? (delivered ? 'partly_dropped' : 'dropped') : 'delivered',
        terminals_delivered: Math.min(delivered, 20),
        terminals_dropped: Math.min(dropped, 20)
      }
      void ipcRenderer
        .invoke('telemetry:track', 'terminal_input_after_restart', props)
        .catch(() => {})
    }
  }
}
