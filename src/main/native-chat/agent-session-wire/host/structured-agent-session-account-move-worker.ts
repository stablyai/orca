import { agentSessionLeaseMayBeHeld } from '../../../../shared/agent-session/lifecycle/leases/agent-session-lease-adjudication'
import type { AgentSessionRecord } from '../../../../shared/agent-session/lifecycle/agent-session-record'
import { isDeepStrictEqual } from 'node:util'
import type { StructuredAgentSessionHost } from './structured-agent-session-host'
import type { StructuredAgentSessionHostSession } from './structured-agent-session-host-types'
import type {
  AccountMove,
  Result,
  WorkerMove
} from './structured-agent-session-account-move-transition'
import { moveTurnState } from './structured-agent-session-account-move-queue'
import { moveExitProved } from './structured-agent-session-account-move-exit'

// A reservation that failed before process commit leaves the old placement behind.
function failedReservationGone(latest: AgentSessionRecord, oldFence: number) {
  const { lease, lastRunPlacement } = latest
  const death = lease.deathEvidence
  return (
    lastRunPlacement?.fence === oldFence &&
    !agentSessionLeaseMayBeHeld(lease) &&
    death?.ownerFence !== undefined &&
    death.ownerFence > oldFence &&
    death.ownerFence < lease.runtimeFence &&
    (death.kind === 'pid-absent' || death.kind === 'exit-observed')
  )
}

export async function finishWorkerMove(
  host: StructuredAgentSessionHost,
  session: StructuredAgentSessionHostSession | undefined,
  input: AccountMove,
  worker: WorkerMove,
  result: Result,
  released: AgentSessionRecord | undefined,
  cancelled: () => boolean
) {
  const { record, turn, operationId } = input
  const id = record.sessionId
  const { store, logger } = host.deps
  try {
    if (
      !worker.assigned ||
      !session ||
      !turn ||
      result.outcome !== 'interrupted-without-resume' ||
      cancelled()
    ) {
      return
    }
    const { journal } = session
    await host.serialize(id, async () => {
      if (
        cancelled() ||
        !worker.current() ||
        (await moveTurnState(journal, turn, record.lease.runtimeFence)) !== 'cancellation'
      ) {
        return
      }
      const submission = await journal.reads.submission(operationId)
      if (submission && submission.dispatchState !== 'rejected') {
        return
      }
      if (!result.exitProven) {
        if (!cancelled()) {
          worker.finish(result, 'interrupted')
        }
        return
      }
      const latest = store.getRecord(id)
      const gone =
        latest &&
        !host.reads.agentRunning(id) &&
        ((released &&
          isDeepStrictEqual(latest.lease, released.lease) &&
          isDeepStrictEqual(latest.lastRunPlacement, released.lastRunPlacement)) ||
          failedReservationGone(latest, record.lease.runtimeFence) ||
          (await moveExitProved(latest, Math.max(0, input.deadline - Date.now()))))
      if (cancelled() || !isDeepStrictEqual(latest?.lease, store.getRecord(id)?.lease)) {
        return
      }
      if (gone && !host.reads.agentRunning(id)) {
        worker.finish(result, 'lost')
      } else if (submission?.dispatchState === 'rejected') {
        worker.finish(result, 'refused')
      }
    })
  } catch (error) {
    logger.warn('checking interrupted worker failed', {
      scope: 'account-move',
      sessionId: id,
      error
    })
  } finally {
    // Startup may reject this Continue after Stop or a deadline has released the move.
    if (
      worker.assigned &&
      result.outcome === 'interrupted-without-resume' &&
      session?.restartSelection?.messageId === operationId
    ) {
      const refused = cancelled() ? () => {} : worker.lateRefusal
      if (refused) {
        session.workerContinue = { id: operationId, refused }
      }
    }
    worker.finish(result, 'silent')
  }
}
