import type { OrchestrationDb } from '../../db/orchestration-db'
import type { OrcaRuntimeService } from '../../../orca-runtime'
import { dispatchAssigneeCoordinatorKey } from '../../../rpc/methods/orchestration/messaging/recipient-routing'
import { runBoundToCoordinator } from '../../addressing/orchestration-caller-identity'
import type { RuntimeMessageWaiters } from '../../mailbox/runtime-message-waiters'

/** Workers resting while they wait on their own Run, where their Dispatch's mail is redirected. */
export class RedirectedMailWaits {
  // The Run can change hands before its wait ends, so its binding cannot name who was held.
  private readonly heldByMailbox = new Map<string, Set<string>>()

  constructor(
    private readonly runtime: OrcaRuntimeService,
    private readonly messageWaiters: () => Pick<RuntimeMessageWaiters, 'waitingRunMailboxes'>
  ) {}

  hold(db: OrchestrationDb, dispatchId: string): { mailboxes: string[] } | undefined {
    const dispatch = db.dispatches.getDispatchContextById(dispatchId)
    if (!dispatch || (dispatch.status !== 'pending' && dispatch.status !== 'dispatched')) {
      return undefined
    }
    const { assignee_handle, process_incarnation, host_scope } = dispatch
    const recovered =
      !dispatch.assignee_orca_session_id &&
      process_incarnation &&
      dispatch.assignee_pane_key &&
      assignee_handle &&
      !this.runtime.parts.records.getLiveTerminalPaneKey(assignee_handle)
        ? this.runtime.parts.records.resolveTerminalHandleByProcessIncarnation(
            process_incarnation,
            host_scope
          )
        : null
    const key = dispatchAssigneeCoordinatorKey(
      recovered ? { ...dispatch, assignee_handle: recovered } : dispatch,
      () => Boolean(db.federatedDispatches.getFederatedDispatch(dispatchId)),
      (handle) => this.runtime.parts.records.getLiveTerminalPaneKey(handle),
      (handle) => this.runtime.parts.records.getTerminalProcessIncarnation(handle)
    )
    if (!key) {
      return undefined
    }
    // A named wait survives the creation of a newer Run on the same pane or session.
    const mailboxes: string[] = []
    for (const mailbox of this.messageWaiters().waitingRunMailboxes()) {
      const run = db.runs.getRunRaw(mailbox.slice('run:'.length))
      if (!run || run.legacy || run.id === dispatch.run_id || !runBoundToCoordinator(run, key)) {
        continue
      }
      const held = this.heldByMailbox.get(mailbox) ?? new Set()
      this.heldByMailbox.set(mailbox, held.add(`dispatch:${dispatchId}`))
      mailboxes.push(mailbox)
    }
    return mailboxes.length ? { mailboxes } : undefined
  }

  /** The Dispatch mailboxes whose workers this wait held back. */
  release(mailbox: string): Iterable<string> {
    const held = this.heldByMailbox.get(mailbox) ?? []
    this.heldByMailbox.delete(mailbox)
    return held
  }
}
