import { AGENT_STATUS_STALE_AFTER_MS } from '#shared/agent-status/contracts/agent-status-freshness'
import { yieldToEventLoop } from '#shared/concurrency/event-loop-yield'
import { mapWithConcurrency } from '#shared/concurrency/map-with-concurrency'
import type { FleetAgentStatusEvidence } from '#shared/orchestration/fleet/orchestration-fleet-agent-status-evidence'
import type { OrcaRuntimeService } from '../../../../../orca-runtime'

/** Worker reads share a live answer this long, so the 10 s connector poll does not probe each time. */
const CONFIRMATION_REUSE_MS = 60_000
const PROBE_CONCURRENCY = 4

type AgentPresenceRuntime = Pick<OrcaRuntimeService, 'checkTerminalAgentPresence'>
type Confirmation = { reportedAt: number; confirmedAt: number }

const confirmationsByRuntime = new WeakMap<AgentPresenceRuntime, Map<string, Confirmation>>()

function currentConfirmations(
  runtime: AgentPresenceRuntime,
  now: number
): Map<string, Confirmation> {
  const confirmations = confirmationsByRuntime.get(runtime) ?? new Map<string, Confirmation>()
  confirmationsByRuntime.set(runtime, confirmations)
  for (const [handle, { confirmedAt }] of confirmations) {
    if (now - confirmedAt > CONFIRMATION_REUSE_MS) {
      confirmations.delete(handle)
    }
  }
  return confirmations
}

/** A running turn is left to go stale: a hung one has a live process too. */
function isStaleFinishedTurn({ activity, clock }: FleetAgentStatusEvidence, now: number): boolean {
  return (
    activity.state === 'done' &&
    activity.connectionId === null &&
    !activity.restoredUnconfirmed &&
    !activity.providerSessionOnly &&
    now - clock.at > AGENT_STATUS_STALE_AFTER_MS
  )
}

/** Hooks go quiet once a turn ends, so these workers' old finished-turn reports still count while
 *  the process that sent them runs. */
export async function confirmRestingAgents(
  runtime: AgentPresenceRuntime,
  workers: readonly { agentTerminalHandle: string | null }[],
  statuses: readonly FleetAgentStatusEvidence[],
  now: number
): Promise<readonly FleetAgentStatusEvidence[]> {
  const handles = new Set(workers.map((worker) => worker.agentTerminalHandle))
  const confirmations = currentConfirmations(runtime, now)
  const confirmed = new Map<FleetAgentStatusEvidence, number>()
  const unconfirmed: { evidence: FleetAgentStatusEvidence; handle: string }[] = []
  for (const evidence of statuses) {
    const handle = evidence.binding.kind === 'unresolved' ? null : evidence.binding.terminalHandle
    if (!handle || !handles.has(handle) || !isStaleFinishedTurn(evidence, now)) {
      continue
    }
    const known = confirmations.get(handle)
    if (known?.reportedAt === evidence.clock.at) {
      confirmed.set(evidence, known.confirmedAt)
    } else {
      unconfirmed.push({ evidence, handle })
    }
  }
  await mapWithConcurrency(unconfirmed, PROBE_CONCURRENCY, async ({ evidence, handle }) => {
    // The process read runs on this thread, so many resting workers must not read back to back.
    await yieldToEventLoop()
    const reportedAt = evidence.clock.at
    const presence = await runtime
      .checkTerminalAgentPresence(handle, reportedAt)
      .catch(() => 'unverifiable' as const)
    if (presence === 'live') {
      confirmations.set(handle, { reportedAt, confirmedAt: now })
      confirmed.set(evidence, now)
    }
  })
  return confirmed.size === 0
    ? statuses
    : statuses.map((evidence) => {
        const processConfirmedAt = confirmed.get(evidence)
        return processConfirmedAt === undefined ? evidence : { ...evidence, processConfirmedAt }
      })
}
