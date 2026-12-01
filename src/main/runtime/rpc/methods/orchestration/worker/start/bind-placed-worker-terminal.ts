import type { OrcaRuntimeService } from '../../../../../orca-runtime'
import type { OrchestrationDb } from '../../../../../orchestration/db/orchestration-db'
import { OrchestrationError } from '../../../../../orchestration/orchestration-error'
import { requireWorkerAuthority } from './placement/worker-placement-topology'
import type { BoundRetainedSession } from './readiness/bound-retained-session'

type PrepareParams = Parameters<OrchestrationDb['prepareStartingWorkerAuthority']>[0]
type TerminalAuthority = Pick<PrepareParams, 'paneKey' | 'processIncarnation'> &
  Partial<Pick<PrepareParams, 'launchTokenHash' | 'hostScope'>>

/**
 * Binds a placed worker's terminal to its starting Dispatch, from the pane's live identity unless
 * the placement fixed one; a retained chat's claim already bound it, so that only checks the start
 * is still running. A `--same-session` retry's bind also returns the session it bound: the
 * pane, the process, and the PTY and native process the handle reaches, all read in the bind's own
 * tick, so every brief write after it can be fenced to that session.
 */
export function bindPlacedWorkerTerminal(
  runtime: OrcaRuntimeService,
  db: OrchestrationDb,
  retainedChat: { assertStarting: (dispatchId: string) => void } | undefined,
  bind: Omit<PrepareParams, keyof TerminalAuthority> & { authority?: TerminalAuthority }
): BoundRetainedSession | undefined {
  if (retainedChat) {
    retainedChat.assertStarting(bind.dispatchId)
    return undefined
  }
  const { authority, ...params } = bind
  const live = authority ?? requireWorkerAuthority(runtime, bind.handle)
  const pin = bind.retainedSessionOfRetry
  let bound: BoundRetainedSession | undefined
  if (pin) {
    if (!live.paneKey || !live.processIncarnation) {
      throw new OrchestrationError(
        'worker_identity_changed',
        `The session Dispatch ${pin.ownerDispatchId} retained has no pane process to bind, so no brief was sent.`
      )
    }
    const recipient = runtime.getTerminalPromptRequestBinding(bind.handle)
    bound = {
      resourceId: pin.resourceId,
      paneKey: live.paneKey,
      processIncarnation: live.processIncarnation,
      recipient: { ptyId: recipient.ptyId, processIncarnation: recipient.processIncarnation }
    }
  }
  db.prepareStartingWorkerAuthority({ ...live, ...params })
  return bound
}
