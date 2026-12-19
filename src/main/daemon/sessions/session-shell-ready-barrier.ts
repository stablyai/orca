import { createOsc133CommandFinishedScanner } from '../../../shared/terminal/output/terminal-osc133-command-finished'
import {
  POWERSHELL_STARTUP_INPUT_END,
  POWERSHELL_STARTUP_INPUT_PENDING,
  SHELL_READY_TIMEOUT_MS,
  shellReadyMarkerComesFromLineEditor
} from '../../../shared/terminal/output/shell-ready-marker-timing'
import { extractOnlyTerminalQueryReplies } from '../../../shared/terminal/protocol/queries/terminal-query-reply'
import {
  installDeviceAttributesResponder,
  STARTUP_DA1_RESPONSE
} from '../emulation/startup-device-attributes-responder'
import { PostReadyFlushGate } from '../shell-readiness/post-ready-flush-gate'
import {
  createShellStartupOutputScanState,
  drainShellStartupOutputScanState,
  scanShellStartupOutput,
  type ShellStartupOutputScanState
} from '../../pty/shell-startup/shell-startup-output-scanner'
import type { HeadlessEmulator } from '../emulation/headless-emulator'
import type { SubprocessHandle } from './session-subprocess-handle'
import { basename } from 'node:path'
import type { ShellReadyState } from '../protocol/daemon-rpc-contract'

// Ctrl+U kills typed text left of the cursor in wrapped shells.
// The leading space keeps the cursor off column 0, where bash rings the bell on ^U (e.g. on an already empty line).
const KILL_TYPED_LINE = ' \x15'

/** True when `data` leaves unsubmitted typed text on the current line after any line-submit/clear control. */
function hasTrailingTypedLine(data: string): boolean {
  let tailStart = 0
  for (let i = 0; i < data.length; i++) {
    const code = data.charCodeAt(i)
    // CR, LF, Ctrl-C, Ctrl-D, Ctrl-U submit or clear the active line (e.g. an answered rc-file read prompt).
    if (code === 0x0d || code === 0x0a || code === 0x03 || code === 0x04 || code === 0x15) {
      tailStart = i + 1
    }
  }
  if (tailStart === 0) {
    return true
  }
  const tail = data.slice(tailStart)
  return tail.length > 0 && !extractOnlyTerminalQueryReplies(tail)
}

export type SessionShellReadyBarrierDeps = {
  sessionId: string
  subprocess: SubprocessHandle
  responderTerminal?: HeadlessEmulator['responderTerminal'] | undefined
  shellReadySupported: boolean
  shellReadyTimeoutMs: number | undefined
  installDeviceAttributesFilter(includeCursor: boolean): void
  releaseDeviceAttributesFilter(): void
  acceptStartupIngress(data: string): void
  /** A held startup command reached the shell: input the pane's idle proof must see. */
  noteQueuedInputWritten?(): void
  /** Use an injected file-log sink because detached daemon stdio is ignored. */
  reportReadinessEvent?(event: string, details: Record<string, unknown>): void
}

/** Strip startup markers and hold startup commands until shell readiness resolves. */
export class SessionShellReadyBarrier {
  private _state: ShellReadyState
  private scanState: ShellStartupOutputScanState | null = null
  private readyTimer: ReturnType<typeof setTimeout> | null = null
  private releaseDeviceAttributesResponder: (() => void) | null = null
  private powerShellInput: ReturnType<typeof trackPowerShellStartupInput> | null = null
  private preReadyStdinQueue: string[] = []
  private typedAhead = false
  private readonly postReadyFlushGate: PostReadyFlushGate

  private readonly deps: Omit<SessionShellReadyBarrierDeps, 'responderTerminal'>

  constructor(deps: SessionShellReadyBarrierDeps) {
    const { responderTerminal, ...retainedDeps } = deps
    this.deps = retainedDeps
    if (deps.shellReadySupported && responderTerminal) {
      const pwsh = basename(deps.subprocess.shellPath ?? '').toLowerCase() === 'pwsh'
      if (pwsh) {
        this.powerShellInput = trackPowerShellStartupInput()
      }
      this._state = 'pending'
      this.scanState = createShellStartupOutputScanState()
      // pwsh queries the cursor before the first prompt, then PSReadLine queries again before accepting input.
      this.releaseDeviceAttributesResponder = installDeviceAttributesResponder({
        parser: responderTerminal.parser,
        cursor: pwsh ? responderTerminal.buffer : undefined,
        response: STARTUP_DA1_RESPONSE,
        reply: (data) => this.deps.subprocess.write(data)
      })
      deps.installDeviceAttributesFilter(pwsh)
      this.readyTimer = setTimeout(() => {
        this.onShellReadyTimeout()
      }, deps.shellReadyTimeoutMs ?? SHELL_READY_TIMEOUT_MS)
    } else {
      this._state = 'unsupported'
    }

    this.postReadyFlushGate = new PostReadyFlushGate(
      () => this.flushPreReadyQueue(),
      shellReadyMarkerComesFromLineEditor(deps.subprocess.shellPath ?? '')
    )
  }

  get state(): ShellReadyState {
    return this._state
  }

  /** The emulator must retain ownership of startup replies through PSReadLine input. */
  get startupPending(): boolean {
    return this._state === 'pending' || this.powerShellInput !== null
  }

  /** Keep startup commands queued through the post-marker flush window. */
  get isGatingWrites(): boolean {
    return this._state === 'pending' || this.postReadyFlushGate.isPending
  }

  /** A startup command still waits for the shell; it may start an agent with no other event. */
  get hasQueuedInput(): boolean {
    return this.preReadyStdinQueue.length > 0
  }

  /** Queues `data` when the gate is closed; false means the caller must write it through. */
  tryEnqueue(data: string): boolean {
    // The prompt can replay before TerminalHost submits the command.
    this.powerShellInput?.submit(data)
    if (!this.isGatingWrites) {
      return false
    }
    this.preReadyStdinQueue.push(data)
    return true
  }

  /** Track unsubmitted input typed while a startup command is held, so the flush can clear the line first. */
  observeTypedInput(data: string): void {
    if (this.preReadyStdinQueue.length === 0 || !data || extractOnlyTerminalQueryReplies(data)) {
      return
    }
    this.typedAhead = hasTrailingTypedLine(data)
  }

  ingestSubprocessData(data: string): void {
    let releaseStartupDeviceAttributes = false
    if (this._state === 'pending' && this.scanState) {
      const scanned = scanShellStartupOutput(this.scanState, data)
      data = scanned.output
      if (scanned.ready && this.powerShellInput) {
        // Answer a cursor query buffered with the prompt before writing the command.
        this.deps.acceptStartupIngress(data)
        this.transitionToReady(scanned.postMarkerBytesObserved)
        return
      }
      if (scanned.ready) {
        this.transitionToReady(scanned.postMarkerBytesObserved)
        releaseStartupDeviceAttributes = true
      }
    } else {
      this.postReadyFlushGate.notifyData()
      const end = this.powerShellInput?.scan(data) ?? -1
      if (end >= 0) {
        // Return query handling before forwarding the command's own output, even in the same chunk.
        this.deps.acceptStartupIngress(data.slice(0, end))
        this.releaseDeviceAttributes()
        data = data.slice(end)
      }
    }
    this.deps.acceptStartupIngress(data)
    if (releaseStartupDeviceAttributes) {
      this.releaseDeviceAttributes()
    }
  }

  releaseHeldBytes(): string {
    if (!this.scanState) {
      return ''
    }
    const heldBytes = drainShellStartupOutputScanState(this.scanState)
    this.scanState = null
    // Preserve an incomplete marker prefix when timeout or exit ends scanning.
    this.deps.acceptStartupIngress(heldBytes)
    return heldBytes
  }

  /** Release startup query handling on every completion path. */
  releaseDeviceAttributes(): void {
    if (this.powerShellInput) {
      this.powerShellInput = null
      this.clearReadyTimer()
    }
    this.releaseDeviceAttributesResponder?.()
    this.releaseDeviceAttributesResponder = null
    this.deps.releaseDeviceAttributesFilter()
  }

  clearReadyTimer(): void {
    if (this.readyTimer) {
      clearTimeout(this.readyTimer)
      this.readyTimer = null
    }
  }

  clearPendingWrites(): void {
    this.preReadyStdinQueue = []
    this.typedAhead = false
    this.postReadyFlushGate.clear()
  }

  clearFlushGate(): void {
    this.postReadyFlushGate.clear()
  }

  freezeForHandover(): void {
    this.clearReadyTimer()
    this.postReadyFlushGate.clear()
  }

  unfreezeAfterAbortedHandover(): void {
    if (this.startupPending && !this.readyTimer) {
      const timeoutMs = this.deps.shellReadyTimeoutMs ?? SHELL_READY_TIMEOUT_MS
      this.readyTimer = setTimeout(() => this.onShellReadyTimeout(), timeoutMs)
    } else if (this._state === 'ready' && this.preReadyStdinQueue.length > 0) {
      this.postReadyFlushGate.arm(false)
    }
  }

  getHandoverState(): {
    state: ShellReadyState
    pendingWrites: string[]
    typedAhead: boolean
  } {
    return {
      state: this._state,
      pendingWrites: [...this.preReadyStdinQueue],
      typedAhead: this.typedAhead
    }
  }

  dispose(): void {
    this.clearReadyTimer()
    this.scanState = null
    this.powerShellInput = null
    this.releaseDeviceAttributesResponder?.()
    this.releaseDeviceAttributesResponder = null
    this.clearPendingWrites()
  }

  private transitionToReady(postMarkerBytesObserved = false): void {
    this._state = 'ready'
    this.scanState = null
    // Bound the reply window even if a custom reader never emits a command marker.
    if (!this.powerShellInput) {
      this.clearReadyTimer()
    }
    if (this.preReadyStdinQueue.length === 0) {
      return
    }
    this.postReadyFlushGate.arm(postMarkerBytesObserved)
  }

  // Log only the shell basename to avoid disclosing home-directory paths.
  private reportReadiness(event: string, details: Record<string, unknown>): void {
    const shellPath = this.deps.subprocess.shellPath
    try {
      this.deps.reportReadinessEvent?.(event, {
        sessionId: this.deps.sessionId,
        shell: shellPath ? basename(shellPath) : 'unknown',
        ...details
      })
    } catch {
      // A throwing diagnostic sink must not strand the barrier after its ready timer is cleared.
    }
  }

  private onShellReadyTimeout(): void {
    this.readyTimer = null
    if (this._state !== 'pending') {
      this.releaseDeviceAttributes()
      return
    }
    this.reportReadiness('shell-ready-timeout', {
      timeoutMs: this.deps.shellReadyTimeoutMs ?? SHELL_READY_TIMEOUT_MS
    })
    this._state = 'timed_out'
    this.releaseDeviceAttributes()
    this.releaseHeldBytes()
    this.flushPreReadyQueue()
  }

  private flushPreReadyQueue(): void {
    const queued = this.preReadyStdinQueue
    this.preReadyStdinQueue = []
    // Only clear a partial prompt line when the shell reached its line editor; on timeout an rc-file reader may still own stdin.
    if (this._state === 'ready' && this.typedAhead) {
      this.deps.subprocess.write(KILL_TYPED_LINE)
    }
    this.typedAhead = false
    for (const data of queued) {
      this.deps.noteQueuedInputWritten?.()
      this.deps.subprocess.write(data)
    }
  }
}

// PSReadLine submits each CR separately and queries the cursor again between startup lines.
function trackPowerShellStartupInput() {
  let lines = 0,
    waitingForReader = false,
    finished = 0,
    boundary = -1
  const scanner = createOsc133CommandFinishedScanner(
    () => {
      finished++
    },
    (end, option) => {
      // Programs can emit their own C/D markers between lines. Only the wrapper knows the last input.
      waitingForReader ||= option === POWERSHELL_STARTUP_INPUT_PENDING
      if (boundary < 0 && (lines === 1 || option === POWERSHELL_STARTUP_INPUT_END)) {
        boundary = end
      }
    }
  )
  return {
    submit(data: string) {
      lines += Math.max(1, data.match(/\r/g)?.length ?? 0)
    },
    scan(data: string): number {
      if (!lines) {
        return -1
      }
      const lastFinish = scanner.scan(data)
      if (boundary >= 0) {
        return boundary
      }
      // Without PSReadLine there are only prompt completion markers.
      return !waitingForReader && finished >= lines ? lastFinish : -1
    }
  }
}
