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
  held: <T>(write: () => Promise<T>) => Promise<T | false>,
  /** Null where the workflow keeps no position. */
  round: number | null,
  wasReopened: () => Promise<boolean>,
  /** Whether something else decides about the step by now, whatever the approval says. */
  isSuperseded: () => Promise<boolean> = async () => false,
  waiting = waitingReason(step.name, step.kind === 'person' ? 'owner' : null)
): Promise<Approval | 'abandoned' | 'superseded' | 'parked'> {
  const { actor, ticket, claim } = run
  const approver = step.kind === 'person' ? 'owner' : null
  // A person's gate waits for the owner, who can only decide with run agents off on this
  // computer. While it holds the claim, the service cannot write this computer's person token.
  const parksNow = async () => {
    if (!approver || !actor.machineId) {
      return false
    }
    const machines = await online(() => context.machines.list(actor))
    return machines.find((machine) => machine.id === actor.machineId)?.runAgents === false
  }
  const list = () => online(() => context.approvals.list(actor, ticket.id))
  const sameClaim = (approval: Approval) => resuming || approval.claimNumber === claim.claimNumber
  /** Asked before the ticket last went back or was reopened, it does not count. */
  const thisRound = (approval: Approval) =>
    approval.round === round ||
    // Asked by an engine from before rounds.
    (approval.round === null && round === 1 && sameClaim(approval))
  const latest = async () =>
    (await list())
      .filter((approval) => approval.step === step.name && (round === null || thisRound(approval)))
      .sort((a, b) => Date.parse(b.requestedAt) - Date.parse(a.requestedAt))[0]
  const ask = () =>
    online(() =>
      approver || round !== null
        ? context.approvals.request(actor, ticket.id, step.name, approver, round ?? undefined)
        : context.approvals.request(actor, ticket.id, step.name)
    )
  const again = async (waited: Approval): Promise<Approval> => {
    if (round === null) {
      return (await latest()) ?? waited
    }
    // Sync can replace our request with one a member may decide, which never passes this step.
    const same = (await list()).find(({ id }) => id === waited.id)
    const counts = same && (!approver || same.approver === approver) && same.round === round
    return counts ? same : ask()
  }

  // An approval from an earlier run never covers this one.
  let approval = resuming || round !== null ? await latest() : undefined
  if (approver && approval?.approver !== approver) {
    approval = undefined
  }
  if (!approval || (approval.decision === 'pending' && approval.round !== round)) {
    approval = await ask()
  }
  // Once the ticket shows this run or its wait, finding it open means a person reopened it.
  const { status: shown } = await online(() => context.tickets.get(actor, ticket.id))
  if (!resuming && shown === 'open' && (await online(wasReopened))) {
    return 'abandoned'
  }
  let asked = resuming || shown !== 'open'
  run.setWaitingOn('approval')
  try {
    while (approval.decision === 'pending') {
      const ours = await held(() =>
        setTicketStatusWhileClaimed(
          context,
          actor,
          claim,
          'needs-approval',
          approver ? waiting : '',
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
      if (await online(isSuperseded)) {
        return 'superseded'
      }
      // Parked: the run lets go of its claim, and picks the ticket up once the gate is decided.
      if (ours && (await parksNow())) {
        return 'parked'
      }
      await sleep(run.pollMs)
      approval = await again(approval)
    }
    return (await online(isSuperseded)) ? 'superseded' : approval
  } finally {
    run.setWaitingOn(null)
  }
}
