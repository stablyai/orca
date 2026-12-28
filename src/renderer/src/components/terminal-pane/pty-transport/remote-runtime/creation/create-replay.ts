import type { RuntimeStatus } from '#shared/remote-runtime/session-graph/runtime-session-contracts'
import {
  isRecoverableRemoteRuntimeConnectionError,
  toRemoteRuntimeClientErrorLike
} from '#shared/remote-runtime/remote-runtime-client-error-classification'
import { TERMINAL_CREATE_IDEMPOTENCY_RUNTIME_CAPABILITY } from '#shared/terminal/runtime-policy/terminal-runtime-capabilities'
import type { BoundTerminal } from '../attachment/bound-terminal'
import type { PaneHostCalls } from '../host/pane-host-calls'
import { REMOTE_RUNTIME_AUTO_RECOVERY_TIMEOUT_MS } from '../recovery/remote-runtime-pty-recovery-limits'
import type { RemoteRuntimePtyRecoveryState } from '../recovery/remote-runtime-pty-recovery-state'

const TERMINAL_CREATE_RETRY_DELAYS_MS = [250, 500, 1000, 2000, 4000, 8000, 15_000, 30_000] as const
const NO_DEADLINE = Infinity

function retryDelayMs(attempt: number): number {
  return TERMINAL_CREATE_RETRY_DELAYS_MS[
    Math.min(attempt, TERMINAL_CREATE_RETRY_DELAYS_MS.length - 1)
  ]
}

/** The connection failed, not the create: the host may have made the terminal. */
function isLostAnswer(error: unknown): boolean {
  return isRecoverableRemoteRuntimeConnectionError(toRemoteRuntimeClientErrorLike(error))
}

/** Repeats a create whose answer was lost, and never starts a second terminal for one the host may already have made. */
export class CreateReplay {
  private retryWait: {
    timer: ReturnType<typeof setTimeout>
    resolve: (continueRetrying: boolean) => void
  } | null = null
  // Why: after an unknown result, every later attempt must reconcile first so older runtimes cannot duplicate the PTY.
  private terminalOutcomeUnknown = false
  private agentSessionOutcomeUnknown = false
  private firstUnknownError: unknown = null

  constructor(
    private readonly bound: Pick<BoundTerminal, 'destroyed'>,
    private readonly recovery: Pick<
      RemoteRuntimePtyRecoveryState,
      'currentPhase' | 'isActive' | 'begin'
    >,
    private readonly hostCalls: Pick<PaneHostCalls, 'callForCreate'>,
    private readonly onAttemptFailed: () => void
  ) {}

  get mustReconcile(): boolean {
    return this.terminalOutcomeUnknown || this.agentSessionOutcomeUnknown
  }

  /** Once a structured outcome is ambiguous, only its stable host operation may be replayed. */
  get mustReplayAgentSession(): boolean {
    return this.agentSessionOutcomeUnknown
  }

  cancelWait(): void {
    const waiting = this.retryWait
    this.retryWait = null
    if (waiting) {
      clearTimeout(waiting.timer)
      waiting.resolve(false)
    }
  }

  /** Null: gave up, or a newer open took over. Then the outcome may still be unknown. */
  async run<TCreated>(
    kind: 'terminal' | 'agent-session',
    invoke: (timeoutMs: number, reconcileExisting: boolean) => Promise<TCreated>,
    isCurrent: () => boolean
  ): Promise<TCreated | null> {
    const isWanted = (): boolean => !this.bound.destroyed && isCurrent()
    let retryAttempt = 0
    // Ordinary create needs proven v2 replay support before retrying unknown outcomes; structured operations already carry that proof.
    let idempotencySupported = kind === 'agent-session'
    let reconcileExisting =
      kind === 'agent-session' ? this.agentSessionOutcomeUnknown : this.terminalOutcomeUnknown
    // Share recovery’s full deadline so create reconciliation cannot abandon while UI remains recovering without work.
    let deadlineAt = this.recovery.isActive
      ? Date.now() + REMOTE_RUNTIME_AUTO_RECOVERY_TIMEOUT_MS
      : NO_DEADLINE
    let lastError: unknown =
      this.firstUnknownError ?? new Error('Remote terminal creation was cancelled.')
    while (isWanted() && !this.cutoffReached()) {
      if (deadlineAt - Date.now() <= 0) {
        break
      }
      while (reconcileExisting && !idempotencySupported && isWanted() && !this.cutoffReached()) {
        let status: RuntimeStatus
        try {
          const remainingMs = deadlineAt - Date.now()
          if (remainingMs <= 0) {
            break
          }
          status = await this.hostCalls.callForCreate<RuntimeStatus>(
            'status.get',
            undefined,
            Math.min(5_000, remainingMs)
          )
        } catch (statusError) {
          if (!isLostAnswer(statusError)) {
            throw statusError
          }
          // Why first: a newer open owns the recovery and the user's wake by now.
          if (!isWanted()) {
            break
          }
          deadlineAt = this.noteFailedAttempt(deadlineAt)
          const delayMs = retryDelayMs(retryAttempt)
          retryAttempt += 1
          const remainingMs = deadlineAt - Date.now()
          if (
            remainingMs <= 0 ||
            this.cutoffReached() ||
            !(await this.waitToRetry(Math.min(delayMs, remainingMs)))
          ) {
            break
          }
          continue
        }
        if (!status.capabilities?.includes(TERMINAL_CREATE_IDEMPOTENCY_RUNTIME_CAPABILITY)) {
          throw lastError
        }
        idempotencySupported = true
      }
      const createRemainingMs = deadlineAt - Date.now()
      if (!isWanted() || createRemainingMs <= 0) {
        break
      }
      try {
        return await invoke(Math.min(15_000, createRemainingMs), reconcileExisting)
      } catch (error) {
        lastError = error
        if (!isLostAnswer(error)) {
          throw error
        }
        if (kind === 'agent-session') {
          this.agentSessionOutcomeUnknown = true
        } else {
          this.terminalOutcomeUnknown = true
        }
        this.firstUnknownError ??= error
        reconcileExisting = true
        if (!isWanted()) {
          break
        }
        deadlineAt = this.noteFailedAttempt(deadlineAt)
        const remainingMs = deadlineAt - Date.now()
        if (remainingMs <= 0 || this.cutoffReached()) {
          break
        }
        const delayMs = retryDelayMs(retryAttempt)
        retryAttempt += 1
        if (!(await this.waitToRetry(Math.min(delayMs, remainingMs)))) {
          break
        }
      }
    }
    return null
  }

  /** The first failure starts the pane's recovery, and with it the time that is left. */
  private noteFailedAttempt(deadlineAt: number): number {
    this.onAttemptFailed()
    if (deadlineAt !== NO_DEADLINE) {
      return deadlineAt
    }
    const newDeadlineAt = Date.now() + REMOTE_RUNTIME_AUTO_RECOVERY_TIMEOUT_MS
    if (!this.recovery.isActive) {
      this.recovery.begin()
    }
    return newDeadlineAt
  }

  private waitToRetry(delayMs: number): Promise<boolean> {
    if (this.bound.destroyed) {
      return Promise.resolve(false)
    }
    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        if (this.retryWait?.timer === timer) {
          this.retryWait = null
        }
        resolve(!this.bound.destroyed)
      }, delayMs)
      timer.unref?.()
      this.retryWait = { timer, resolve }
    })
  }

  private cutoffReached(): boolean {
    return this.recovery.currentPhase === 'disconnected'
  }
}
