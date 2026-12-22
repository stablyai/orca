import type { Approval, WorkflowStep, EngineContext } from '../contracts'
import { waitingReason } from '../approvals'
import { setTicketStatusWhileClaimed } from './ticket-status'
import type { Outage } from './through-outage'
import type { ClaimedRun } from './claimed-run'

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

/** Asks for the step's approval and waits on it, keeping the ticket in needs-approval. */
export async function awaitApproval(
  context: EngineContext,
  run: ClaimedRun,
  step: WorkflowStep,
  resuming: boolean,
  claimLost: () => boolean,
  online: Outage,
  held: <T>(write: () => Promise<T>) => Promise<T | false>
): Promise<'approved' | 'rejected' | 'abandoned'> {
  const { actor, ticket, claim } = run
  const approver = step.kind === 'person' ? 'owner' : null
  const list = () => online(() => context.approvals.list(actor, ticket.id))
  const latest = async () =>
    (await list())
      .filter((approval) => approval.step === step.name)
      .sort((a, b) => Date.parse(b.requestedAt) - Date.parse(a.requestedAt))[0]
  const ask = () =>
    online(() =>
      approver
        ? context.approvals.request(actor, ticket.id, step.name, approver)
        : context.approvals.request(actor, ticket.id, step.name)
    )
  const again = async (waited: Approval): Promise<Approval> => {
    if (!approver) {
      return (await latest()) ?? waited
    }
    // Sync can replace our request with one a member may decide, which never passes this step.
    const same = (await list()).find(({ id }) => id === waited.id)
    return same?.approver === approver ? same : ask()
  }

  // An approval from an earlier run never covers this one.
  let approval = resuming || approver ? await latest() : undefined
  if (approver && approval) {
    const ours = resuming || approval.claimNumber === claim.claimNumber
    approval = ours && approval.approver === approver ? approval : undefined
  }
  approval ??= await ask()
  run.setWaitingOn('approval')
  // Once this wait has shown on the ticket, finding it open means a person reopened it.
  let asked = resuming
  try {
    while (approval.decision === 'pending') {
      const ours = await held(() =>
        setTicketStatusWhileClaimed(
          context,
          actor,
          claim,
          'needs-approval',
          approver ? waitingReason(step.name, approver) : '',
          (status) =>
            // A rejection already moved it, and must stand even if this engine stops now.
            !((asked && status === 'open') || (approver && status === 'needs-owner'))
        )
      )
      asked ||= ours
      run.reportStarted()
      const { status } = await online(() => context.tickets.get(actor, ticket.id))
      if (
        run.isStopping() ||
        claimLost() ||
        !ours ||
        status === 'stopping' ||
        status === 'cancelled'
      ) {
        return 'abandoned'
      }
      await sleep(run.pollMs)
      approval = await again(approval)
    }
    return approval.decision
  } finally {
    run.setWaitingOn(null)
  }
}
