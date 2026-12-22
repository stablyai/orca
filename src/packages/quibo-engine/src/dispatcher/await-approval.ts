import type { WorkflowStep, EngineContext } from '../contracts'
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
  const latest = async () =>
    (await online(() => context.approvals.list(actor, ticket.id)))
      .filter((approval) => approval.step === step.name)
      .sort((a, b) => Date.parse(b.requestedAt) - Date.parse(a.requestedAt))[0]

  // An approval from an earlier run never covers this one.
  let approval = resuming ? await latest() : undefined
  approval ??= await online(() => context.approvals.request(actor, ticket.id, step.name))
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
          '',
          (status) => !(asked && status === 'open')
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
      approval = (await latest()) ?? approval
    }
    return approval.decision
  } finally {
    run.setWaitingOn(null)
  }
}
