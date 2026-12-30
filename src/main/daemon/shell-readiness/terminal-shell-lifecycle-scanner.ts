import { parseCsiDecimalSlice } from '#shared/terminal/protocol/escape/terminal-mode-scan-tail'
import { buildProcessBoundaryGround } from '#shared/terminal/protocol/input-modes/terminal-mode-reset-profiles'
import {
  closesAppOsc133Zone,
  withOsc133Output
} from '#shared/terminal/output/terminal-osc133-command-finished'
import type { TerminalOwner } from '#shared/terminal/pty/lifecycle/terminal-owner'
import { TerminalArmedInputModes } from './terminal-armed-input-modes'
import { TerminalShellPromptPhase } from './terminal-shell-prompt-phase'

// Retain split DECSET/OSC payloads across PTY or SSH chunks without unbounded memory.
const SCAN_TAIL_LIMIT = 4096

// These enables invalidate cached shell ownership until fresh proof arrives.
const TUI_MODE_ENABLES = new Set([47, 1000, 1002, 1003, 1004, 1005, 1006, 1015, 1016, 1047, 1049])
const ALTERNATE_SCREEN_MODES = new Set([47, 1047, 1049])

// Groups: 1 OSC payload, 2–5 private mode, 6–9 kitty prefix/params, 10–11 XTMODKEYS level.
const SEQUENCE_RE =
  // oxlint-disable-next-line no-control-regex -- terminal escape sequences require control chars
  /\x1b\]133;([^\x07\x1b]*)(?:\x07|\x1b\\)|\x1b\[\?([0-9;]*)([hl])|\x9b\?([0-9;]*)([hl])|\x1b\[([<>=])([0-9;]*)u|\x9b([<>=])([0-9;]*)u|\x1bc|\x1b\[>4(?:;([0-9]*))?m|\x9b>4(?:;([0-9]*))?m/g
// Sync frames and cursor visibility cannot change shell ownership or arm an input mode.
// Factored common `\x1b` prefix with zero capture groups lets Yarr/Irregexp reject plain SGR/sync chunks in one pass.
const MAY_CHANGE_STATE =
  // oxlint-disable-next-line no-control-regex -- VT control prefixes
  /\x1b(?:\]133;[^\x07\x1b]*(?:\x07|\x1b\\)|c|\[(?:\?(?!2026[hl]|25[hl])|[<>=][0-9;]*u|>4(?:;[0-9]*)?m))|\x9b(?:\?(?!2026[hl]|25[hl])|[<>=][0-9;]*u|>4(?:;[0-9]*)?m)/

export type ShellLifecycleScanEvents = {
  /** Chunk index after a suspected-death OSC 133;D; the caller must refeed the unconsumed remainder. */
  uncleanDeathTriggerEnd?: number
  /** Where that OSC 133;D begins in the chunk; 0 when it began in an earlier one. */
  uncleanDeathTriggerStart?: number
  /** An OSC 133;D closed a command that had entered the alternate screen and left it cleanly. */
  cleanExitCandidate?: { generation: number }
}

/** Feed terminal bytes in order; generation checks reject ownership proofs invalidated by later output. */
export class TerminalShellLifecycleScanner {
  private scanTail = ''
  private ownerState: TerminalOwner | undefined
  private generationState = 0
  private altActive = false
  private commandEnteredAlternateScreen = false
  private adjacentMarkers = ''
  private readonly promptPhase = new TerminalShellPromptPhase()
  private readonly inputModes = new TerminalArmedInputModes()

  constructor(private shellMarksSeenState = false) {}

  /** Any OSC 133 mark, ever: this scanner's own D handling covers that shell. */
  get shellMarksSeen(): boolean {
    return this.shellMarksSeenState
  }

  get owner(): TerminalOwner | undefined {
    return this.ownerState
  }

  get generation(): number {
    return this.generationState
  }

  get focusReportingArming(): number | null {
    return this.inputModes.focusReportingArming
  }

  get isAlternateScreenActive(): boolean {
    return this.altActive
  }

  /** Markers suggest an idle shell prompt; a hint only, since any program can print them. */
  get isIdleAtPrompt(): boolean {
    return this.promptPhase.atPrompt && !this.altActive
  }

  get commandActivity(): 'running' | 'idle' | 'unknown' {
    return this.promptPhase.inCommand ? 'running' : this.isIdleAtPrompt ? 'idle' : 'unknown'
  }

  /** Input was just submitted: no prompt is idle until the next clean cycle. */
  forgetIdlePrompt(): void {
    this.promptPhase.reset()
  }

  trySetOwner(generation: number): boolean {
    if (generation !== this.generationState) {
      return false
    }
    this.ownerState = 'shell'
    return true
  }

  groundProcessBoundary(): string {
    const ground = buildProcessBoundaryGround({
      keepFocusReporting: this.inputModes.hostOwnsFocusReporting
    })
    this.scan(ground)
    return ground
  }

  seedOwner(owner: TerminalOwner | undefined, opts: { alternateScreen?: boolean } = {}): void {
    this.generationState += 1
    this.ownerState = owner
    this.promptPhase.reset()
    if (opts.alternateScreen !== undefined) {
      // Restored bytes bypass scan(), so seed alternate-screen state to retain death detection.
      this.altActive = opts.alternateScreen
      this.commandEnteredAlternateScreen = opts.alternateScreen
    }
  }

  scan(chunk: string): ShellLifecycleScanEvents {
    const events: ShellLifecycleScanEvents = {}
    // Skip regex work on plain output; an incomplete escape already leaves scanTail nonempty.
    if (this.scanTail.length === 0 && !chunk.includes('\x1b') && !chunk.includes('\x9b')) {
      if (chunk.length > 0) {
        this.adjacentMarkers = withOsc133Output(this.adjacentMarkers, chunk, 0, chunk.length)
      }
      return events
    }
    const previousTailLength = this.scanTail.length
    const input = previousTailLength === 0 ? chunk : this.scanTail + chunk
    this.scanTail = this.extractScanTail(input)
    // A private mode can still break adjacent OSC 133 markers.
    if (!this.adjacentMarkers && !MAY_CHANGE_STATE.test(input)) {
      return events
    }
    // The shared regex is safe because scan() is synchronous and never re-enters.
    SEQUENCE_RE.lastIndex = 0
    let match: RegExpExecArray | null
    let outputEnd = 0
    while ((match = SEQUENCE_RE.exec(input)) !== null) {
      const token = match[0]
      const oscPayload = match[1]
      const markersBefore =
        match.index > outputEnd
          ? withOsc133Output(this.adjacentMarkers, input, outputEnd, match.index)
          : this.adjacentMarkers
      outputEnd = match.index + token.length
      this.adjacentMarkers =
        oscPayload === undefined ? '' : (markersBefore + oscPayload.slice(0, 1)).slice(-2)
      if (token === '\x1bc') {
        this.revoke()
        this.inputModes.reset()
        this.promptPhase.reset()
        this.altActive = false
        this.commandEnteredAlternateScreen = false
        continue
      }
      if (oscPayload !== undefined) {
        if (
          this.handleOsc133(
            oscPayload,
            markersBefore,
            match.index,
            outputEnd,
            previousTailLength,
            events
          )
        ) {
          return events
        }
        continue
      }
      if (token.endsWith('m')) {
        // Our injected ground disarms XTMODKEYS; only enables revoke ownership.
        const rawLevel = match[10] ?? match[11]
        const level = rawLevel ? parseCsiDecimalSlice(rawLevel, 0, rawLevel.length) : 0
        if (level > 0) {
          this.revoke()
        }
        this.inputModes.applyModifyOtherKeys(level)
        continue
      }
      const kittyPrefix = match[6] ?? match[8]
      if (kittyPrefix !== undefined) {
        // Our reset pops and clears kitty flags; only nonzero push/set parameters revoke ownership.
        const kittyParams = match[7] ?? match[9] ?? ''
        const firstSep = kittyParams.indexOf(';')
        const first = parseCsiDecimalSlice(
          kittyParams,
          0,
          firstSep === -1 ? kittyParams.length : firstSep
        )
        if (kittyPrefix !== '<' && Number.isInteger(first) && first > 0) {
          this.revoke()
        }
        this.inputModes.applyKittyKeyboard(kittyPrefix, kittyParams)
        continue
      }
      const rawParams = match[2] ?? match[4] ?? ''
      if (rawParams.length > 0) {
        this.applyPrivateModeRange(rawParams, 0, rawParams.length, (match[3] ?? match[5]) === 'h')
      }
    }
    if (input.length - this.scanTail.length > outputEnd) {
      this.adjacentMarkers = withOsc133Output(
        this.adjacentMarkers,
        input,
        outputEnd,
        input.length - this.scanTail.length
      )
    }
    return events
  }

  private handleOsc133(
    oscPayload: string,
    markersBefore: string,
    matchStart: number,
    matchEnd: number,
    previousTailLength: number,
    events: ShellLifecycleScanEvents
  ): boolean {
    this.shellMarksSeenState = true
    const marker = oscPayload[0]
    this.promptPhase.observe(oscPayload, markersBefore)
    if (marker === 'C') {
      this.revoke()
      this.inputModes.markCommandStart()
      this.commandEnteredAlternateScreen = false
      return false
    }
    if (marker === 'A') {
      this.inputModes.markPrompt()
    }
    // An app closing its own OSC zone is still running; its D does not prove exit (#10923).
    if (marker !== 'D' || closesAppOsc133Zone(markersBefore, oscPayload)) {
      return false
    }
    // Armed modes suggest unclean death, but each D needs proof because nested shells also emit it.
    const uncleanDeath = this.inputModes.markCommandEnd() || this.altActive
    const cleanExit = !uncleanDeath && this.commandEnteredAlternateScreen && !this.altActive
    this.revoke()
    this.commandEnteredAlternateScreen = false
    if (uncleanDeath) {
      this.scanTail = ''
      // Clamp the chunk-relative boundary defensively; carried tails contain only incomplete sequences.
      events.uncleanDeathTriggerEnd = Math.max(0, matchEnd - previousTailLength)
      events.uncleanDeathTriggerStart = Math.max(0, matchStart - previousTailLength)
      return true
    }
    if (cleanExit) {
      events.cleanExitCandidate = { generation: this.generationState }
    }
    return false
  }

  private applyPrivateModeRange(input: string, start: number, end: number, enabled: boolean): void {
    let segStart = start
    while (segStart < end) {
      let segEnd = segStart
      let param = 0
      let overflow = false
      while (segEnd < end) {
        const ch = input.charCodeAt(segEnd)
        if (ch === 0x3b) {
          break
        }
        if (param <= 1_000_000) {
          param = param * 10 + (ch - 0x30)
        } else {
          overflow = true
        }
        segEnd++
      }
      if (!overflow && segEnd > segStart) {
        if (enabled && TUI_MODE_ENABLES.has(param)) {
          this.revoke()
        }
        this.inputModes.applyPrivateMode(param, enabled)
        if (ALTERNATE_SCREEN_MODES.has(param)) {
          this.inputModes.switchScreen(enabled)
          this.altActive = enabled
          if (enabled) {
            this.commandEnteredAlternateScreen = true
          }
        }
      }
      segStart = segEnd + 1
    }
  }

  private revoke(): void {
    this.generationState += 1
    this.ownerState = undefined
  }

  private extractScanTail(chunk: string): string {
    const len = chunk.length
    if (len === 0) {
      return ''
    }
    const lastEsc = chunk.lastIndexOf('\x1b')
    // Any ESC before the final char whose next char isn't `]` rules out an open OSC 133 earlier in `chunk`.
    if (lastEsc !== -1) {
      const oscCandidate =
        lastEsc === len - 1 ? (lastEsc > 0 ? chunk.lastIndexOf('\x1b', lastEsc - 1) : -1) : lastEsc
      if (
        oscCandidate !== -1 &&
        oscCandidate + 1 < len &&
        chunk.charCodeAt(oscCandidate + 1) === 0x5d &&
        isIncompleteLifecycleOscSlice(chunk, oscCandidate, len)
      ) {
        return len - oscCandidate > SCAN_TAIL_LIMIT ? '' : chunk.slice(oscCandidate)
      }
    }
    if (!isCsiTailEndingChar(chunk.charCodeAt(len - 1))) {
      return ''
    }
    const lastC1 = chunk.lastIndexOf('\x9b')
    const start = lastEsc > lastC1 ? lastEsc : lastC1
    if (start === -1 || len - start > SCAN_TAIL_LIMIT) {
      return ''
    }
    return isIncompleteCsiTailSlice(chunk, start, len) ? chunk.slice(start) : ''
  }
}

function isCsiTailEndingChar(code: number): boolean {
  return (
    code === 0x1b ||
    code === 0x5b ||
    code === 0x9b ||
    code === 0x3f ||
    code === 0x3c ||
    code === 0x3e ||
    code === 0x3d ||
    code === 0x3b ||
    (code >= 0x30 && code <= 0x39)
  )
}

function isIncompleteCsiTailSlice(chunk: string, start: number, len: number): boolean {
  const tailLen = len - start
  const lead = chunk.charCodeAt(start)
  if (tailLen === 1) {
    return true
  }
  let bodyStart: number
  if (lead === 0x1b) {
    if (chunk.charCodeAt(start + 1) !== 0x5b) {
      return false
    }
    if (tailLen === 2) {
      return true
    }
    bodyStart = start + 2
  } else {
    bodyStart = start + 1
  }
  const prefix = chunk.charCodeAt(bodyStart)
  if (prefix !== 0x3f && prefix !== 0x3c && prefix !== 0x3e && prefix !== 0x3d) {
    return false
  }
  for (let i = bodyStart + 1; i < len; i++) {
    const ch = chunk.charCodeAt(i)
    if ((ch < 0x30 || ch > 0x39) && ch !== 0x3b) {
      return false
    }
  }
  return true
}

/** `input[oscStart..inputLen)` starts with `\x1b]`; true only while it could still become a complete OSC 133. */
function isIncompleteLifecycleOscSlice(input: string, oscStart: number, inputLen: number): boolean {
  const bodyStart = oscStart + 2
  const bodyLen = inputLen - bodyStart
  if (bodyLen < 4) {
    if (bodyLen >= 1 && input.charCodeAt(bodyStart) !== 0x31) {
      return false
    }
    if (bodyLen >= 2 && input.charCodeAt(bodyStart + 1) !== 0x33) {
      return false
    }
    if (bodyLen >= 3 && input.charCodeAt(bodyStart + 2) !== 0x33) {
      return false
    }
    return true
  }
  if (
    input.charCodeAt(bodyStart) !== 0x31 ||
    input.charCodeAt(bodyStart + 1) !== 0x33 ||
    input.charCodeAt(bodyStart + 2) !== 0x33 ||
    input.charCodeAt(bodyStart + 3) !== 0x3b
  ) {
    return false
  }
  // Payload may end mid-ST: the trailing ESC is the first half of `\x1b\`.
  for (let i = bodyStart + 4; i < inputLen; i++) {
    const ch = input.charCodeAt(i)
    if (ch === 0x07) {
      return false
    }
    if (ch === 0x1b) {
      return i === inputLen - 1
    }
  }
  return true
}
