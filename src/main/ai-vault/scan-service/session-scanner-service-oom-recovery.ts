import type { ChildProcess } from 'node:child_process'
import {
  rejectAiVaultServiceCall,
  type AiVaultServicePendingCall
} from './session-scanner-service-client-state'
import { markBunAotHelperExited } from '../../runtime/bun-aot-helper-session-health'
import { resumeInterruptedScan } from './session-scanner-service-request-deadline'
import { recordAiVaultServiceExit } from './session-scanner-service-exit'

/** Holds a faulted child's scans until its exit says whether it ran out of heap, then reruns them once. */
export class AiVaultServiceOutOfMemoryRecovery {
  private ranOutOfMemory = false
  private drainingScans = 0
  private readonly awaitingExit = new Set<AiVaultServicePendingCall>()
  // Set from a fault until the dead child says whether it ran out of heap; the next spawn needs that.
  private exitVerdict: PromiseWithResolvers<void> | null = null

  get afterOutOfMemory(): boolean {
    return this.ranOutOfMemory
  }

  get scanDraining(): boolean {
    return this.drainingScans > 0
  }

  get heldCallCount(): number {
    return this.awaitingExit.size
  }

  get pendingVerdict(): Promise<void> | null {
    return this.exitVerdict?.promise ?? null
  }

  /** Returns the faulted calls that were not held, for the caller to retry or reject now. */
  onFault(
    child: ChildProcess,
    error: Error,
    active: AiVaultServicePendingCall[],
    retire: boolean,
    queue: AiVaultServicePendingCall[],
    onSettled: () => void
  ): AiVaultServicePendingCall[] {
    // A scan that exhausted the heap would exhaust it again; hold it until the exit says why.
    // Retired children were alive at the fault; one that runs out of heap while retiring is not rerun.
    const scans = active.filter((call) => call.sent && call.request.operation === 'scan')
    // A retiring child has been told to stop, but its scan may still be unwinding.
    this.drainingScans += scans.length
    // Requeue a scan interrupted for History exactly once. The draining count above
    // still blocks both clients until the previous worker exits.
    const resumed = scans.filter(resumeInterruptedScan)
    const held =
      this.ranOutOfMemory || retire ? [] : scans.filter((call) => !resumed.includes(call))
    for (const call of held) {
      this.awaitingExit.add(call)
    }
    const verdict = retire ? null : Promise.withResolvers<void>()
    this.exitVerdict = verdict ?? this.exitVerdict
    recordAiVaultServiceExit(child, error, (outOfMemory) => {
      if (!retire && (child.exitCode !== null || child.signalCode !== null)) {
        markBunAotHelperExited(child)
      }
      this.drainingScans -= scans.length
      this.ranOutOfMemory ||= outOfMemory
      if (verdict) {
        if (this.exitVerdict === verdict) {
          this.exitVerdict = null
        }
        verdict.resolve()
      }
      for (const call of held.toReversed()) {
        if (!this.awaitingExit.delete(call)) {
          continue
        }
        if (outOfMemory && !call.cancelled) {
          // The replacement child never saw this request; cancelling it there must not await an ack.
          call.sent = false
          queue.unshift(call)
        } else {
          rejectAiVaultServiceCall(call, error)
        }
      }
      onSettled()
    })
    return active.filter((call) => !held.includes(call) && !resumed.includes(call))
  }

  rejectAll(error: Error): void {
    for (const call of this.awaitingExit) {
      rejectAiVaultServiceCall(call, error)
    }
    this.awaitingExit.clear()
    this.exitVerdict?.resolve()
    this.exitVerdict = null
  }
}
