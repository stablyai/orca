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

// oxlint-disable-next-line no-control-regex -- terminal escape sequences require control chars
const LIFECYCLE_OSC = /\x1b\]133;([^\x07\x1b]*)(?:\x07|\x1b\\)/
// oxlint-disable-next-line no-control-regex -- terminal escape sequences require control chars
const PRIVATE_MODE = /\x1b\[\?([0-9;]*)([hl])|\x9b\?([0-9;]*)([hl])/
// oxlint-disable-next-line no-control-regex -- terminal escape sequences require control chars
const KITTY_KEYBOARD = /\x1b\[([<>=])([0-9;]*)u|\x9b([<>=])([0-9;]*)u/
// oxlint-disable-next-line no-control-regex -- terminal escape sequences require control chars
const FULL_RESET = /\x1bc/
// oxlint-disable-next-line no-control-regex -- terminal escape sequences require control chars
const MODIFY_OTHER_KEYS = /\x1b\[>4(?:;([0-9]*))?m|\x9b>4(?:;([0-9]*))?m/

function lifecyclePattern(privateModes: RegExp, flags = ''): RegExp {
  return new RegExp(
    [LIFECYCLE_OSC, privateModes, KITTY_KEYBOARD, FULL_RESET, MODIFY_OTHER_KEYS]
      .map((re) => re.source)
      .join('|'),
    flags
  )
}

// Groups: 1 OSC payload, 2–5 private mode, 6–9 kitty prefix/params, 10–11 XTMODKEYS level.
const SEQUENCE_RE = lifecyclePattern(PRIVATE_MODE, 'g')
// Sync frames and cursor visibility cannot change shell ownership or arm an input mode.
// oxlint-disable-next-line no-control-regex -- VT control prefixes
const MAY_CHANGE_STATE = lifecyclePattern(/(?:\x1b\[|\x9b)\?(?!2026[hl]|25[hl])/)

export type ShellLifecycleScanEvents = {
  /** Chunk index after a suspected-death OSC marker; the caller must refeed the unconsumed remainder. */
  uncleanDeathTriggerEnd?: number
  inheritedScreenAtShell?: () => boolean
  /** Where that marker begins in the chunk; 0 when it began in an earlier one. */
  uncleanDeathTriggerStart?: number
  /** An OSC 133;D closed a command that had entered the alternate screen and left it cleanly. */
  cleanExitCandidate?: { generation: number }
}

/** Feed terminal bytes in order; generation checks reject ownership proofs invalidated by later output. */
export class TerminalShellLifecycleScanner {
  private scanTail = ''
  private shellMarksSeenState = false
  private ownerState: TerminalOwner | undefined
  private generationState = 0
  private altActive = false
  private commandEnteredAlternateScreen = false
  private adjacentMarkers = ''
  private readonly promptPhase = new TerminalShellPromptPhase()
  private readonly inputModes = new TerminalArmedInputModes()
  private inheritedPrompt?: { atShell: () => boolean; until: number }

  constructor(
    private readonly shellHistoryUnknown = false,
    private inheritedScreenAtShell?: () => boolean,
    private readonly promptWindowMs = 0
  ) {}

  cancelInheritedPrompt(): void {
    this.inheritedPrompt = undefined
  }

  get canRecoverScreenAfterHandover(): boolean {
    return (
      // Require a marked command. Prompt widgets can also run in a separate foreground group.
      ((!this.shellHistoryUnknown && this.altActive && this.promptPhase.inCommand) ||
        !!this.inheritedScreenAtShell) &&
      !this.scanTail &&
      this.adjacentMarkers !== 'BC' &&
      !this.inputModes.hasNonCommandModes
    )
  }

  /** Any OSC 133 mark, ever: this scanner's own D handling covers that shell. */
  get shellMarksSeen(): boolean {
    return this.shellHistoryUnknown || this.shellMarksSeenState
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
    if (
      this.inheritedPrompt &&
      (!this.adjacentMarkers.endsWith('D') ||
        performance.now() >= this.inheritedPrompt.until ||
        !this.inheritedPrompt.atShell())
    ) {
      this.inheritedPrompt = undefined
    }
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
      const oscPayload = match[1]
      const markersBefore =
        match.index > outputEnd
          ? withOsc133Output(this.adjacentMarkers, input, outputEnd, match.index)
          : this.adjacentMarkers
      outputEnd = match.index + match[0].length
      this.adjacentMarkers =
        oscPayload === undefined ? '' : (markersBefore + oscPayload.slice(0, 1)).slice(-2)
      if (match[0] === '\x1bc') {
        this.revoke()
        this.inputModes.reset()
        this.inheritedScreenAtShell = undefined
        this.promptPhase.reset()
        this.altActive = false
        this.commandEnteredAlternateScreen = false
        continue
      }
      if (oscPayload !== undefined) {
        this.shellMarksSeenState = true
        const marker = oscPayload[0]
        this.promptPhase.observe(oscPayload, markersBefore)
        if (marker === 'C') {
          this.revoke()
          this.inheritedScreenAtShell = undefined
          this.inheritedPrompt = undefined
          this.inputModes.markCommandStart()
          this.commandEnteredAlternateScreen = false
          continue
        }
        if (marker === 'A') {
          this.inputModes.markPrompt()
        }
        if (this.needsExitCheck(oscPayload, markersBefore, events)) {
          this.scanTail = ''
          // Clamp the chunk-relative boundary defensively; carried tails contain only incomplete sequences.
          events.uncleanDeathTriggerEnd = Math.max(
            0,
            match.index + match[0].length - previousTailLength
          )
          events.uncleanDeathTriggerStart = Math.max(0, match.index - previousTailLength)
          return events
        }
        continue
      }
      if (match[0].endsWith('m')) {
        // Our injected ground disarms XTMODKEYS; only enables revoke ownership.
        const level = Number(match[10] ?? match[11] ?? '') || 0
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
        const first = Number(kittyParams.split(';')[0])
        if (kittyPrefix !== '<' && Number.isInteger(first) && first > 0) {
          this.revoke()
        }
        this.inputModes.applyKittyKeyboard(kittyPrefix, kittyParams)
        continue
      }
      const enabled = (match[3] ?? match[5]) === 'h'
      for (const rawParam of (match[2] ?? match[4] ?? '').split(';')) {
        if (rawParam === '') {
          continue
        }
        const param = Number(rawParam)
        if (!Number.isInteger(param)) {
          continue
        }
        if (enabled && TUI_MODE_ENABLES.has(param)) {
          this.revoke()
          if (param === 1004) {
            this.inheritedScreenAtShell = undefined
          }
        }
        this.inputModes.applyPrivateMode(param, enabled)
        if (ALTERNATE_SCREEN_MODES.has(param)) {
          this.inheritedScreenAtShell = undefined
          this.inputModes.switchScreen(enabled)
          this.altActive = enabled
          if (enabled) {
            this.commandEnteredAlternateScreen = true
          }
        }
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

  private needsExitCheck(
    payload: string,
    markersBefore: string,
    events: ShellLifecycleScanEvents
  ): boolean {
    if (this.inheritedPrompt) {
      const prompt = this.inheritedPrompt
      this.inheritedPrompt = undefined
      if (payload === 'A' && markersBefore.endsWith('D') && prompt.atShell()) {
        events.inheritedScreenAtShell = prompt.atShell
        return true
      }
    }
    // An app closing its own OSC zone is still running; its D does not prove exit (#10923).
    if (payload[0] !== 'D' || closesAppOsc133Zone(markersBefore, payload)) {
      return false
    }
    const uncleanDeath = this.inputModes.markCommandEnd() || this.altActive
    const cleanExit = !uncleanDeath && this.commandEnteredAlternateScreen && !this.altActive
    this.revoke()
    this.commandEnteredAlternateScreen = false
    if (uncleanDeath) {
      this.inheritedScreenAtShell = undefined
      return true
    }
    if (
      this.inheritedScreenAtShell &&
      /^D;[0-9]{1,3}$/.test(payload) &&
      this.inheritedScreenAtShell()
    ) {
      // Forward D immediately. Only a complete adjacent A can hold output for an inherited exit.
      this.inheritedPrompt = {
        atShell: this.inheritedScreenAtShell,
        until: performance.now() + this.promptWindowMs
      }
      this.inheritedScreenAtShell = undefined
    }
    if (cleanExit) {
      events.cleanExitCandidate = { generation: this.generationState }
    }
    return false
  }

  private revoke(): void {
    this.generationState += 1
    this.ownerState = undefined
  }

  private extractScanTail(chunk: string): string {
    const input = retainableTailWindow(chunk)
    const oscStart = input.lastIndexOf('\x1b]')
    if (oscStart !== -1 && isIncompleteLifecycleOsc(input.slice(oscStart))) {
      return boundTail(input.slice(oscStart))
    }
    const start = Math.max(input.lastIndexOf('\x1b'), input.lastIndexOf('\x9b'))
    if (start === -1) {
      return ''
    }
    const tail = boundTail(input.slice(start))
    if (tail === '\x1b' || tail === '\x1b[' || tail === '\x9b' || tail === '') {
      return tail
    }
    const params = tail.startsWith('\x1b[')
      ? tail.slice(2)
      : tail.startsWith('\x9b')
        ? tail.slice(1)
        : undefined
    return params !== undefined && /^[?<>=][0-9;]*$/.test(params) ? tail : ''
  }
}

/** Only the last bytes can be carried. An escape inside them also rules out an OSC left open before them. */
function retainableTailWindow(chunk: string): string {
  if (chunk.length <= SCAN_TAIL_LIMIT) {
    return chunk
  }
  const window = chunk.slice(-SCAN_TAIL_LIMIT)
  const escape = window.indexOf('\x1b')
  return escape === -1 || escape === window.length - 1 ? chunk : window
}

function boundTail(tail: string): string {
  return tail.length > SCAN_TAIL_LIMIT ? '' : tail
}

/** `tail` starts with `\x1b]`; true only while it could still become a complete OSC 133. */
function isIncompleteLifecycleOsc(tail: string): boolean {
  const body = tail.slice(2)
  if (body.length < 4) {
    return '133;'.startsWith(body)
  }
  // Payload may end mid-ST: the trailing ESC is the first half of `\x1b\`.
  // oxlint-disable-next-line no-control-regex -- terminal escape sequences require control chars
  return body.startsWith('133;') && /^[^\x07\x1b]*\x1b?$/.test(body.slice(4))
}
