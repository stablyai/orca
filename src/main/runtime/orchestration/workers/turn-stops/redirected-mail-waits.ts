import type { OrchestrationDb } from '../../db/orchestration-db'
import type { OrcaRuntimeService } from '../../../orca-runtime'
import {
  currentDispatchAssigneeRun,
  selectRunBoundDispatchRecipient
} from '../../../rpc/methods/orchestration/messaging/recipient-routing'
import type { RuntimeMessageWaiters } from '../../mailbox/runtime-message-waiters'

/** Workers resting while they wait on their own Run, where their Dispatch's mail is redirected. */
export class RedirectedMailWaits {
  // The Run can change hands before its wait ends, so its binding cannot name who was held.
  private readonly heldByMailbox = new Map<string, Set<string>>()

  constructor(
    private readonly runtime: OrcaRuntimeService,
    private readonly messageWaiters: () => Pick<RuntimeMessageWaiters, 'trackRunChecks'>
  ) {}

  hold(db: OrchestrationDb, dispatchId: string): { mailbox: string } | undefined {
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
      !this.runtime.getLiveTerminalPaneKey(assignee_handle)
        ? this.runtime.resolveTerminalHandleByProcessIncarnation(process_incarnation, host_scope)
        : null
    const run = currentDispatchAssigneeRun(
      this.runtime,
      db,
      recovered ? { ...dispatch, assignee_handle: recovered } : dispatch
    )
    const mailbox = selectRunBoundDispatchRecipient(dispatch, run)?.to
    if (!mailbox || !this.messageWaiters().trackRunChecks(mailbox)) {
      return undefined
    }
    const held = this.heldByMailbox.get(mailbox) ?? new Set()
    this.heldByMailbox.set(mailbox, held.add(`dispatch:${dispatchId}`))
    return { mailbox }
  }

  /** The Dispatch mailboxes whose workers this wait held back. */
  release(mailbox: string): Iterable<string> {
    const held = this.heldByMailbox.get(mailbox) ?? []
    this.heldByMailbox.delete(mailbox)
    return held
  }
}
