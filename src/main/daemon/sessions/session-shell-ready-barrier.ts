import { shellReadyMarkerComesFromLineEditor } from '../../../shared/terminal/output/shell-ready-marker-timing'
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
import { reclaimStartupCommand } from '../../../shared/shell/launch/startup-command-staging'
import { readStartupCommandReader } from '../../pty/shell-startup/startup-command-reader'
import type { ShellReadyState } from '../protocol/daemon-rpc-contract'

const SHELL_READY_TIMEOUT_MS = 15_000

// Ctrl+U kills typed text left of the cursor in zsh, bash and fish, the only shells this barrier holds commands for.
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
  responderParser?: HeadlessEmulator['responderParser'] | undefined
  shellReadySupported: boolean
  shellReadyTimeoutMs: number | undefined
  installDeviceAttributesFilter(): void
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
  private preReadyStdinQueue: string[] = []
  private typedAhead = false
  private shellPid: number | null = null
  // Commands wait only here and in the queue; sending and exit both empty them, so one is typed once, never after exit.
  private handoff: { file: string; typed: (program: string | undefined) => string } | null = null
  private readonly postReadyFlushGate: PostReadyFlushGate

  private readonly deps: Omit<SessionShellReadyBarrierDeps, 'responderParser'>

  constructor(deps: SessionShellReadyBarrierDeps) {
    const { responderParser, ...retainedDeps } = deps
    this.deps = retainedDeps
    if (deps.shellReadySupported && responderParser) {
      this._state = 'pending'
      this.scanState = createShellStartupOutputScanState()
      // Answer startup DA1 locally so shells waiting for it can reach their ready marker.
      this.releaseDeviceAttributesResponder = installDeviceAttributesResponder({
        parser: responderParser,
        response: STARTUP_DA1_RESPONSE,
        reply: (data) => this.deps.subprocess.write(data)
      })
      deps.installDeviceAttributesFilter()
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

  /** Keep startup commands queued through the post-marker flush window. */
  get isGatingWrites(): boolean {
    return this._state === 'pending' || this.postReadyFlushGate.isPending
  }

  /** A startup command still waits for the shell; it may start an agent with no other event. */
  get hasQueuedInput(): boolean {
    return this.preReadyStdinQueue.length > 0 || this.handoff !== null
  }

  /** Queues `data` when the gate is closed; false means the caller must write it through. */
  tryEnqueue(data: string): boolean {
    if (!this.isGatingWrites) {
      return false
    }
    this.preReadyStdinQueue.push(data)
    return true
  }

  /** The shell's start files run the command in `file`; type it at ready timeout only if `file` is still unclaimed. */
  setHandoff(file: string, typed: (program: string | undefined) => string): void {
    // Output replayed while the session was built may already have reported ready.
    this.handoff = this._state === 'pending' ? { file, typed } : null
  }

  /** Track unsubmitted input typed while a startup command is held or armed, so its write can clear the line first. */
  observeTypedInput(data: string): void {
    if (!this.hasQueuedInput || !data || extractOnlyTerminalQueryReplies(data)) {
      return
    }
    this.typedAhead = hasTrailingTypedLine(data)
  }

  ingestSubprocessData(data: string): void {
    let releaseStartupDeviceAttributes = false
    if (this._state === 'pending' && this.scanState) {
      const scanned = scanShellStartupOutput(this.scanState, data)
      data = scanned.output
      this.shellPid ??= scanned.shellPid
      if (scanned.ready) {
        this.transitionToReady(scanned.postMarkerBytesObserved)
        releaseStartupDeviceAttributes = true
      }
    } else {
      this.postReadyFlushGate.notifyData()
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

  /** Release startup DA1 authority on every completion path. */
  releaseDeviceAttributes(): void {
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
    this.handoff = null
    this.typedAhead = false
    this.postReadyFlushGate.clear()
  }

  freezeForHandover(): void {
    this.clearReadyTimer()
    this.postReadyFlushGate.clear()
  }

  unfreezeAfterAbortedHandover(): void {
    if (this._state === 'pending' && !this.readyTimer) {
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
    this.releaseDeviceAttributesResponder?.()
    this.releaseDeviceAttributesResponder = null
    this.clearPendingWrites()
  }

  private transitionToReady(postMarkerBytesObserved = false): void {
    this._state = 'ready'
    this.scanState = null
    if (this.handoff) {
      this.handoff = null
      this.deps.noteQueuedInputWritten?.()
    }
    this.clearReadyTimer()
    if (this.preReadyStdinQueue.length === 0) {
      this.typedAhead = false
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
      return
    }
    this.reportReadiness('shell-ready-timeout', {
      timeoutMs: this.deps.shellReadyTimeoutMs ?? SHELL_READY_TIMEOUT_MS
    })
    this._state = 'timed_out'
    this.releaseDeviceAttributes()
    this.releaseHeldBytes()
    if (this.hasQueuedInput) {
      void this.typeUnclaimedCommand()
    }
  }

  private async typeUnclaimedCommand(): Promise<void> {
    const { slavePath, shellPath, pid } = this.deps.subprocess
    const { typing, program } = await readStartupCommandReader({
      slavePath,
      shellPath,
      shellPid: this.shellPid,
      rootPid: pid
    })
    if (typing === 'unsafe') {
      this.reportReadiness('startup-command-not-typed', { program })
      // The shell still has its file and runs it if it reaches a prompt.
      this.clearPendingWrites()
      return
    }
    const reclaimed = this.handoff !== null && (await reclaimStartupCommand(this.handoff.file))
    if (reclaimed && this.handoff) {
      this.preReadyStdinQueue.push(this.handoff.typed(program))
    }
    this.handoff = null
    this.flushPreReadyQueue(typing === 'safe')
  }

  private flushPreReadyQueue(readerOwnsLine = this._state === 'ready'): void {
    const queued = this.preReadyStdinQueue
    this.preReadyStdinQueue = []
    // Only clear a partial prompt line when a shell reads it; on timeout an rc-file reader may still own stdin.
    if (queued.length > 0 && readerOwnsLine && this.typedAhead) {
      this.deps.subprocess.write(KILL_TYPED_LINE)
    }
    this.typedAhead = false
    for (const data of queued) {
      this.deps.noteQueuedInputWritten?.()
      this.deps.subprocess.write(data)
    }
  }
}
