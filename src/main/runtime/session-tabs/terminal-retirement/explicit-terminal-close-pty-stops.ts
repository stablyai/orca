import { codexExitWait } from '../../../agent-hooks/observations/codex-terminal-exit'
import type { RuntimePtyController } from '../../terminal/lifecycle/runtime-pty-controller-contract'
import type { PtyLivenessVerdict } from '#shared/terminal/pty/lifecycle/pty-liveness-verdict'
import { IMMEDIATE_KILL_REPLY_BUDGET_MS } from '../../../daemon/sessions/immediate-kill-reply-budget'
import { SSH_PROVIDER_UNREGISTERED_REASON } from '#shared/terminal/pty/lifecycle/pty-liveness-verdict'
import { errorMessage } from '#shared/errors/error-message'
import type { PtyIncarnationId } from '#shared/terminal/pty/lifecycle/pty-incarnation'
import type { RuntimeTerminalClose } from '#shared/terminal/runtime/runtime-terminal-contracts'

// Include immediate-kill and follow-up inventory budgets; agent exit hooks can delay verification.
const EXPLICIT_TERMINAL_CLOSE_STOP_TIMEOUT_MS = IMMEDIATE_KILL_REPLY_BUDGET_MS + 2_000

/** How an explicit close's stop of its addressed PTY ended. */
export type ExplicitCloseStop = { stopped: boolean }

/** Incarnation each PTY id named when the close was asked; undefined means it had no record yet. */
export type OwedPtyIncarnations = ReadonlyMap<string, PtyIncarnationId | null | undefined>

export const NO_STOP: ExplicitCloseStop = { stopped: false }

// Unknown to known is the same process registering its incarnation, as registration treats it.
export function isSuccessor(
  expected: PtyIncarnationId | null | undefined,
  current: PtyIncarnationId | null | undefined
): boolean {
  return expected != null && current != null && current !== expected
}

export type ExplicitClosePtyStopsHost = {
  getIncarnationId(ptyId: string): PtyIncarnationId | null | undefined
  getController(): RuntimePtyController | null
  getLivenessVerdict(ptyId: string): PtyLivenessVerdict | null | undefined
  markStopRequested(ptyId: string, source: 'operator'): void
  markUnverifiable(ptyId: string, reason: string): void
  isTabPinned(worktreeId: string, tabId: string): boolean
}

/** Stops the terminals of an explicitly closed tab, and reports what became of the one the caller named. */
export class ExplicitClosePtyStops {
  constructor(private readonly host: ExplicitClosePtyStopsHost) {}

  /** Whether another process took the PTY id since the close was asked. */
  isReplaced(ptyId: string, owed: OwedPtyIncarnations): boolean {
    return isSuccessor(owed.get(ptyId), this.host.getIncarnationId(ptyId))
  }

  /** Captured before asking the window, so a failed close never stops a successor reusing a PTY id. */
  captureOwed(ptyIds: Iterable<string>): OwedPtyIncarnations {
    return new Map([...ptyIds].map((ptyId) => [ptyId, this.host.getIncarnationId(ptyId)]))
  }

  describe(
    handle: string,
    tabId: string,
    ptyId: string | null,
    stop: ExplicitCloseStop
  ): RuntimeTerminalClose {
    const close: RuntimeTerminalClose = { handle, tabId, ptyKilled: stop.stopped }
    if (stop.stopped || !ptyId) {
      return close
    }
    const verdict = this.host.getLivenessVerdict(ptyId)
    if (verdict?.status === 'unverifiable') {
      return { ...close, ptyStopVerdict: 'unverifiable', ptyStopReason: verdict.reason }
    }
    if (verdict?.status === 'live') {
      return { ...close, ptyStopVerdict: 'live' }
    }
    return close
  }

  /** Main owns these PTYs once it asked the window to close their tab; only a pinned tab may keep them running. */
  async stopOwedThenRethrow(
    error: unknown,
    target: { worktreeId: string; tabId: string },
    owed: OwedPtyIncarnations,
    addressedPtyId: string
  ): Promise<never> {
    const refused = error instanceof Error && error.message === 'terminal_tab_pinned'
    if (!refused && !this.host.isTabPinned(target.worktreeId, target.tabId)) {
      await this.stop([...owed.keys()], addressedPtyId, owed)
    }
    throw error
  }

  async stop(
    ptyIds: readonly string[],
    addressedPtyId: string,
    owedIncarnations?: OwedPtyIncarnations
  ): Promise<ExplicitCloseStop> {
    let addressedPtyStop = NO_STOP
    const waiting = new Map(
      ptyIds.flatMap((id) => {
        const wait = codexExitWait(id)
        return wait ? [[id, wait] as const] : []
      })
    )
    const now = Date.now()
    const deadlineMs =
      Math.max(
        now,
        ...Array.from(waiting.values(), (wait) => Math.min(wait.deadline, now + 3000))
      ) + EXPLICIT_TERMINAL_CLOSE_STOP_TIMEOUT_MS
    const stopOne = async (ptyId: string) => {
      const expectedIncarnationId = owedIncarnations?.has(ptyId)
        ? owedIncarnations.get(ptyId)
        : this.host.getIncarnationId(ptyId)
      // A successor reusing this id is not what the close asked to stop.
      if (isSuccessor(expectedIncarnationId, this.host.getIncarnationId(ptyId))) {
        return
      }
      this.host.markStopRequested(ptyId, 'operator')
      let stopped = false
      const controller = this.host.getController()
      if (controller?.stopAndWait) {
        try {
          stopped = await controller.stopAndWait(ptyId, {
            deadlineMs,
            ...(waiting.has(ptyId) ? { codexExitWait: waiting.get(ptyId) } : {})
          })
        } catch (error) {
          this.host.markUnverifiable(ptyId, errorMessage(error))
        }
        // Preserve an observed exit when a broader inventory check could not finish.
        if (
          !stopped &&
          expectedIncarnationId &&
          this.host.getIncarnationId(ptyId) === expectedIncarnationId &&
          this.host.getLivenessVerdict(ptyId)?.status === 'exited'
        ) {
          stopped = true
        }
        if (!stopped) {
          const verdict = this.host.getLivenessVerdict(ptyId)
          const providerAlreadyRetiredPty =
            verdict?.status === 'unverifiable' &&
            verdict.reason === SSH_PROVIDER_UNREGISTERED_REASON
          const replaced = isSuccessor(expectedIncarnationId, this.host.getIncarnationId(ptyId))
          if (!providerAlreadyRetiredPty && !replaced) {
            this.host.getController()?.kill(ptyId)
            if (!verdict || verdict.status === 'live') {
              this.host.markUnverifiable(
                ptyId,
                'a follow-up stop was issued but its outcome could not be verified'
              )
            }
          }
        }
      } else {
        stopped = controller?.kill(ptyId) ?? false
      }
      if (ptyId === addressedPtyId) {
        addressedPtyStop = { stopped }
      }
    }
    const pending = Array.from(waiting.keys(), stopOne)
    for (const id of ptyIds) {
      if (!waiting.has(id)) {
        await stopOne(id)
      }
    }
    await Promise.all(pending)
    return addressedPtyStop
  }
}
