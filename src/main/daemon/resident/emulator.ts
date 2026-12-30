import { fitsReply, replyRoom, type ReplySnapshotOptions } from '../emulation/reply-sized-snapshot'
import { noteParsedOutput } from '../emulation/quiet-output-memory-release'
import { HeadlessEmulator, type HeadlessEmulatorOptions } from '../emulation/headless-emulator'
import { projectResidentVisibleProjection } from '../sessions/suspended-emulator-checkpoint'
import type { TerminalSnapshot } from '../protocol/terminal-snapshot'
import { TerminalKittyKeyboardModeTracker } from '#shared/terminal/protocol/input-modes/terminal-kitty-keyboard-mode-tracker'
import {
  advancePreScannedPartialEscapeTail,
  mayBeCappedPartialEscapeTail
} from '#shared/terminal/protocol/escape/terminal-partial-escape-tail'
import { DAEMON_SESSION_SCROLLBACK_ROWS } from '../sessions/daemon-session-scrollback-window'
import { Model, wire } from './bridge'
import {
  snapshot as extract,
  needsStockRepaint,
  fitsSnapshot,
  requiresStockSnapshot
} from './snapshot'
import { firstLineText, project, shellPosition } from './preview'
import type { HeadlessEmulatorExtraSuspendState } from '../emulation/headless-emulator-suspend-state'
import {
  packCheckpoint,
  type SuspendedEmulatorCheckpoint
} from '../sessions/suspended-emulator-checkpoint'
import { type PromptPhase, scanPrompt, disallowed, reject, answerless } from './input'
import { readRegisters, populateTerminal } from './transfer'

declare const Bun: { deepEquals(a: unknown, b: unknown): boolean }
const reasons: Record<string, number> = {}
const journal = { flipped: 0, reasons }
export const counters = {
  restoreDenied: {} as Record<string, number>,
  opened: 0,
  restore: 0,
  writes: 0,
  input: 0,
  firstFits: 0,
  startedStock: 0,
  journal,
  aborted: 0,
  bypassed: 0
}
export const group = { size: 0 }
export const restorable = new WeakSet<SuspendedEmulatorCheckpoint>()

const buffer = new Uint8Array(3 * 131072)
const encode = new TextEncoder(),
  decode = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true })
export class Resident {
  private prompt: PromptPhase = 'waiting'
  private preceding?: number
  resume(
    s: TerminalSnapshot,
    extra: HeadlessEmulatorExtraSuspendState,
    projection: SuspendedEmulatorCheckpoint['visibleProjection']
  ): string {
    this.prompt = 'closed'
    if (!this.writeSync(wire(s))) {
      return 'write'
    }
    const z = this.native
    if (!z || z.sync || z.partialEscapeTail) {
      return 'unsupported'
    }
    z.oscText.cwd = s.cwd
    z.oscText.lastTitle = s.lastTitle ?? null
    // Even a zero-byte idle snapshot can carry a title, cwd or non-default registers.
    if (!this.consumed) {
      this.consumed = 1
    }
    this.preceding = extra.precedingJoinState
    const state = readRegisters(z, this.keys, this.preceding)
    if (!Bun.deepEquals(extra, state)) {
      return 'register'
    }
    const check = extract(z)
    if (!Bun.deepEquals(check, s)) {
      return 'snapshot'
    }
    if (
      !Bun.deepEquals(
        projection,
        project(z, (b) => b.top)
      )
    ) {
      return 'projection'
    }
    return ''
  }

  private fallback?: HeadlessEmulator
  private native?: Model
  private startup?: HeadlessEmulator
  private keys = new TerminalKittyKeyboardModeTracker()
  private debt = 0
  private consumed = 0
  private failed = false
  private disposed = false
  private readonly limit: number
  constructor(private opts: HeadlessEmulatorOptions) {
    this.limit = opts.scrollback ?? DAEMON_SESSION_SCROLLBACK_ROWS
    this.native = this.open(opts.cols, opts.rows)
    group.size++
    counters.opened++
  }
  private open(cols: number, rows: number) {
    return new Model(cols, rows, this.limit)
  }
  private release() {
    if (!this.native) {
      return
    }
    this.native.close()
    this.native = undefined
    group.size--
  }
  private unavailable() {
    if (!this.failed) {
      counters.aborted++
    }
    this.failed = true
    this.release()
    return null
  }
  get hasWriteGap() {
    return this.failed || !!this.fallback?.hasWriteGap
  }
  get partialEscapeTailAnsi() {
    return this.fallback?.partialEscapeTailAnsi ?? this.native?.partialEscapeTail ?? ''
  }
  get canSuspendSynchronously() {
    if (this.hasWriteGap || this.partialEscapeTailAnsi || this.startup) {
      return false
    }
    return this.native ? !this.native.sync : (this.fallback?.canSuspendSynchronously ?? false)
  }
  // Reuse the standard startup reply parser until the DA1 filter is released.
  get responderParser() {
    if (this.fallback) {
      return this.fallback.responderParser
    }
    if (this.startup) {
      return this.startup.responderParser
    }
    const startup = (this.startup = new HeadlessEmulator({ ...this.opts, scrollback: 0 }))
    const parser = startup.responderParser
    const register = parser.registerCsiHandler.bind(parser)
    parser.registerCsiHandler = (id, f) => {
      const handle = register(id, f)
      return {
        dispose: () => {
          if (this.startup !== startup) {
            return
          }
          this.startup = undefined
          handle.dispose()
          startup.dispose()
        }
      }
    }
    return parser
  }
  checkpoint(): SuspendedEmulatorCheckpoint | null {
    const z = this.native
    if (
      !z ||
      this.hasWriteGap ||
      this.startup ||
      z.partialEscapeTail ||
      z.sync ||
      z.top ||
      z.primaryTop
    ) {
      return null
    }
    try {
      const snapshot = extract(z)
      if (
        snapshot.modes.kittyKeyboardFlags !== this.keys.flags ||
        needsStockRepaint(z, snapshot) ||
        requiresStockSnapshot(snapshot)
      ) {
        return null
      }
      const view = project(z, (b) => b.top)
      const result = packCheckpoint(snapshot, readRegisters(z, this.keys, this.preceding), view)
      restorable.add(result)
      return result
    } catch {
      return null
    }
  }
  materialize(reason: string): HeadlessEmulator | null {
    if (this.fallback) {
      return this.fallback
    }
    if (!this.native || this.failed || this.disposed) {
      return null
    }
    let copy: HeadlessEmulator | undefined
    try {
      copy = new HeadlessEmulator(this.opts)
      if (this.consumed) {
        populateTerminal(this.native, copy, this.keys, this.preceding)
      }
      if (copy.hasWriteGap) {
        throw new Error('gap')
      }
    } catch {
      copy?.dispose()
      return this.unavailable()
    }
    this.fallback = copy
    this.release()
    journal.flipped++
    reasons[reason] = (reasons[reason] ?? 0) + 1
    return copy
  }
  private input(s: string) {
    if (this.fallback) {
      this.fallback.writeFireAndForget(s)
      return
    }
    const z = this.native!
    const tail = z.partialEscapeTail
    const original = s
    s = answerless(tail, s)
    const reason = reject(tail, s)
    if (reason) {
      this.materialize(reason)?.writeFireAndForget(original)
      return
    }
    const after = advancePreScannedPartialEscapeTail(tail, s)
    if (after && mayBeCappedPartialEscapeTail(after)) {
      this.materialize('long')?.writeFireAndForget(original)
      return
    }
    const done = encode.encodeInto(s, buffer)
    let stop = 0,
      kept = s
    try {
      if (done.read !== s.length) {
        throw new Error('write size')
      }
      stop = z.feed(buffer, done.written)
      if (stop < 0) {
        throw new Error('native write')
      }
      if (stop & 0x40000000) {
        const count = stop & 0x1fffffff
        if (count === 0) {
          kept = ''
        } else {
          const len = decode.decode(buffer.subarray(0, count)).length
          if (len >= s.length || s.charCodeAt(len) !== 27) {
            throw new Error('cut')
          }
          kept = s.slice(0, len)
        }
      }
    } finally {
      buffer.fill(0, 0, done.written)
    }
    if (kept.length) {
      z.oscText.scanOrApplyPreScanned(kept)
      z.partialEscapeTail = kept === s ? after : advancePreScannedPartialEscapeTail(tail, kept)
      if (stop & 0x20000000 || tail || z.partialEscapeTail) {
        this.keys.scan(kept)
      }
      this.preceding = undefined
      this.consumed += kept.length
      if (this.prompt !== 'closed') {
        this.prompt =
          this.consumed > 2048 || original !== s
            ? 'closed'
            : scanPrompt(this.prompt, tail + kept, z.partialEscapeTail)
      }
      counters.input += kept.length
      counters.writes++
      noteParsedOutput(kept.length)
      this.debt += kept.length
      if (this.debt >= 4096) {
        const budget = Math.min(12, Math.floor(this.debt / 4096))
        this.debt %= 4096
        for (let i = 0; i < budget; i++) {
          if (z.compact() !== 1) {
            break
          }
        }
      }
    }
    if (stop & 0x40000000) {
      this.materialize('vt')?.writeFireAndForget(s.slice(kept.length))
    }
  }
  writeFireAndForget(s: string) {
    if (!s || this.disposed) {
      return
    }
    if (this.startup) {
      this.startup.writeFireAndForget(s)
    }
    if (this.fallback) {
      this.fallback.writeFireAndForget(s)
      return
    }
    if (this.failed) {
      return
    }
    try {
      if (s.length <= 131072) {
        this.input(s)
      } else if (disallowed.test(s)) {
        this.materialize('width')?.writeFireAndForget(s)
      } else {
        for (let i = 0; i < s.length && !this.failed; i += 65536) {
          this.input(s.slice(i, i + 65536))
        }
      }
    } catch {
      this.unavailable()
    }
  }
  writeSync(data: string) {
    if (this.fallback && !this.startup) {
      return this.fallback.writeSync(data)
    }
    if (this.disposed || this.failed) {
      return false
    }
    this.writeFireAndForget(data)
    return !this.hasWriteGap
  }
  freshShellAfterHistorySequence() {
    if (this.native && !this.failed) {
      try {
        return shellPosition(this.native)
      } catch {}
    }
    return this.materialize('shell')?.freshShellAfterHistorySequence() ?? ''
  }
  write(data: string) {
    if (data) {
      this.writeFireAndForget(data)
    }
    return this.fallback?.write('') ?? Promise.resolve()
  }
  private fitPrompt(z: Model, cols: number, rows: number) {
    if (this.prompt !== 'prompt' || z.partialEscapeTail || z.oscText.scanTail) {
      return
    }
    const prev = z.stats()
    const [x, y, depth, , , , alt, paste] = prev
    if (y || depth || prev[5] || alt || x >= cols || z.history || z.sync || z.top) {
      return
    }
    const text = firstLineText(z)
    if (text === undefined || text.length !== x || /[^\x20-\x7e]/.test(text)) {
      return
    }
    const next = this.open(cols, rows)
    let keep = false
    try {
      const line = (paste ? '\x1b[?2004h' : '') + text
      if (line) {
        const { written } = encode.encodeInto(line, buffer)
        try {
          if (next.feed(buffer, written) !== written) {
            return
          }
        } finally {
          buffer.fill(0, 0, written)
        }
      }
      const state = next.stats()
      if (prev.some((v, i) => i !== 3 && i !== 4 && v !== state[i])) {
        return
      }
      if (firstLineText(next) !== text) {
        return
      }
      next.oscText.cwd = z.oscText.cwd
      next.oscText.lastTitle = z.oscText.lastTitle
      keep = true
      return next
    } finally {
      if (!keep) {
        next.close()
      }
    }
  }
  resize(cols: number, rows: number) {
    this.startup?.resize(cols, rows)
    if (this.fallback) {
      this.fallback.resize(cols, rows)
      return
    }
    if (!this.native || (this.opts.cols === cols && this.opts.rows === rows)) {
      return
    }
    if (
      Number.isInteger(cols) &&
      Number.isInteger(rows) &&
      cols >= 2 &&
      rows >= 2 &&
      cols <= 512 &&
      rows <= 320 &&
      fitsSnapshot(cols, rows, this.limit)
    ) {
      try {
        const next = this.consumed ? this.fitPrompt(this.native, cols, rows) : this.open(cols, rows)
        if (next) {
          if (this.consumed) {
            counters.firstFits++
          }
          this.native.close()
          this.native = next
          this.opts = { ...this.opts, cols, rows }
          return
        }
      } catch {}
    }
    this.materialize('resize')?.resize(cols, rows)
  }
  clearScrollback() {
    this.materialize('clear')?.clearScrollback()
  }
  isCursorOnEmptyPromptLine() {
    return this.materialize('cursor')?.isCursorOnEmptyPromptLine() ?? false
  }
  getCwd() {
    return this.fallback?.getCwd() ?? this.native?.oscText.cwd ?? null
  }
  getAppliedSize() {
    return (
      this.fallback?.getAppliedSize() ??
      (this.native ? { cols: this.opts.cols, rows: this.opts.rows } : null)
    )
  }
  getVisibleProjection(): ReturnType<typeof projectResidentVisibleProjection> | null {
    if (this.fallback) {
      return projectResidentVisibleProjection(this.fallback)
    }
    if (!this.native) {
      return null
    }
    try {
      const a = this.native
      const view = project(a, (b) => b.top)
      if (view.modes.kittyKeyboardFlags !== this.keys.flags) {
        throw new Error('keyboard')
      }
      return view
    } catch {
      const em = this.materialize('projection')
      return em ? projectResidentVisibleProjection(em) : null
    }
  }
  getReplySnapshot(opts: ReplySnapshotOptions = {}): TerminalSnapshot | null {
    if (this.fallback) {
      return this.fallback.getReplySnapshot(opts)
    }
    if (!this.native) {
      return null
    }
    try {
      const shot = extract(this.native)
      if (shot.modes.kittyKeyboardFlags !== this.keys.flags) {
        throw new Error('keyboard')
      }
      if (needsStockRepaint(this.native, shot)) {
        return this.materialize('repaint')?.getReplySnapshot(opts) ?? null
      }
      if (requiresStockSnapshot(shot) || !fitsReply(shot, replyRoom(opts))) {
        return this.materialize('budget')?.getReplySnapshot(opts) ?? null
      }
      if (opts.scrollbackRows !== undefined && opts.scrollbackRows < shot.scrollbackLines) {
        const viewer = new HeadlessEmulator(this.opts)
        try {
          if (!viewer.writeSync(wire(shot))) {
            throw new Error('short')
          }
          return { ...viewer.getReplySnapshot(opts), cwd: shot.cwd, lastTitle: shot.lastTitle }
        } finally {
          viewer.dispose()
        }
      }
      return shot
    } catch {
      return this.materialize('snapshot')?.getReplySnapshot(opts) ?? null
    }
  }
  dispose() {
    if (this.disposed) {
      return
    }
    this.disposed = true
    this.startup?.dispose()
    this.fallback?.dispose()
    this.release()
  }
}
