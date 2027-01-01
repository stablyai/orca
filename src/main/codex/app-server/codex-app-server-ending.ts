import type { ManagedProviderProcess } from '../../provider-process/managed-provider-process'
import type { ProviderProcessTree } from '../../provider-process/provider-process-close'
import { afterProviderOutputDrains } from '../../provider-process/provider-exit-output-drain'
import { withLostProviderOutcome } from '../../provider-process/provider-process-exit-status'
import type {
  CodexAppServerConnectionHandlers,
  CodexAppServerExit
} from './codex-app-server-connection-types'
import {
  buildCodexAppServerExitError,
  codexAppServerExitFacts
} from './codex-app-server-exit-error'

/** How one connection ends: by a close, a failed transport or a dead process, in any order. */
export class CodexAppServerEnding {
  closing = false
  /** Several listeners can report one failure; preserves its first, specific cause. */
  terminalError: Error | null = null
  private endedBy: CodexAppServerExit['endedBy']
  private closesInFlight = 0
  private exitReported = false

  constructor(
    private readonly managed: ManagedProviderProcess,
    private readonly handlers: CodexAppServerConnectionHandlers,
    private readonly failPending: (error: Error) => void
  ) {}

  /** The process is gone or its transport failed; a close alone doesn't count. */
  get ended(): boolean {
    return this.managed.rootVerdict === 'exited' || this.terminalError !== null
  }

  buildExitError(cause?: Error, protocolFailure?: boolean): Error {
    return buildCodexAppServerExitError(this.managed, cause, protocolFailure)
  }

  failTransport(error: Error, trigger: NonNullable<CodexAppServerExit['endedBy']>): void {
    this.noteUnexpectedEnd(error, trigger)
    void this.managed.close()
  }

  // Pending calls fail once output drained, so an answer written just before exit still settles
  // its call; the owner is notified only once root exit is proven.
  noteUnexpectedEnd(cause?: Error, trigger?: CodexAppServerExit['endedBy']): void {
    const { managed } = this
    if (!this.terminalError) {
      this.endedBy = this.closing || managed.rootVerdict === 'exited' ? undefined : trigger
      const error = this.buildExitError(cause, trigger === 'protocol')
      this.terminalError = error
      this.handlers.onClose?.(error)
      if (trigger === 'protocol') {
        this.failPending(error)
      } else {
        const { child } = managed
        afterProviderOutputDrains(child.stdout, () => this.failPending(error), child)
      }
    }
    withLostProviderOutcome(this.terminalError, managed.child)
    if (managed.rootVerdict === 'exited' && this.closesInFlight === 0) {
      this.reportExit()
    }
  }

  close(tree?: ProviderProcessTree): Promise<boolean> {
    const { managed } = this
    if (!this.closing) {
      this.handlers.onClose?.(this.terminalError ?? new Error('codex app-server connection closed'))
    }
    this.closing ||= managed.rootVerdict !== 'exited'
    this.closesInFlight += 1
    return managed
      .close(tree)
      .then((result) => {
        if (result.root === 'exited') {
          this.reportExit()
        }
        this.failPending(new Error('codex app-server connection closed'))
        return result.root === 'exited' || result.killDelivered === true
      })
      .finally(() => {
        this.closesInFlight -= 1
        if (managed.rootVerdict === 'exited') {
          this.noteUnexpectedEnd()
        }
      })
  }

  private reportExit(): void {
    if (this.exitReported) {
      return
    }
    this.exitReported = true
    if (this.handlers.onExit) {
      const exit = codexAppServerExitFacts(this.managed, this.closing, this.endedBy)
      this.handlers.onExit(this.terminalError ?? this.buildExitError(), exit)
    }
  }
}
