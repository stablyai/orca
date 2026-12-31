import { AGENT_STATUS_STALE_AFTER_MS } from '#shared/agent-status/contracts/agent-status-freshness'
import { yieldToEventLoop } from '#shared/concurrency/event-loop-yield'
import { mapWithConcurrency } from '#shared/concurrency/map-with-concurrency'
import type { FleetAgentStatusEvidence } from '#shared/orchestration/fleet/orchestration-fleet-agent-status-evidence'
import type { RuntimeOrchestrationPart } from '../../../../../orchestration/runtime-orchestration-part'
import type { PaneAgentsPart } from '../../../../../agent-session/status/pane-agents-part'

/** Worker reads share an answer this long, so the 10 s connector poll does not probe each time. */
const ANSWER_REUSE_MS = 60_000
const PROBE_CONCURRENCY = 4

type AgentPresenceRuntime = {
  parts: {
    orchestration: Pick<RuntimeOrchestrationPart, 'getOrchestrationFleetAgentStatusSnapshot'>
    agents: Pick<PaneAgentsPart, 'checkTerminalAgentPresence'>
  }
}
type PresenceAnswer = { live: boolean; checkedAt: number }

const answersByRuntime = new WeakMap<AgentPresenceRuntime, Map<string, PresenceAnswer>>()

function currentAnswers(runtime: AgentPresenceRuntime, now: number): Map<string, PresenceAnswer> {
  const answers = answersByRuntime.get(runtime) ?? new Map<string, PresenceAnswer>()
  answersByRuntime.set(runtime, answers)
  for (const [report, { checkedAt }] of answers) {
    if (now - checkedAt > ANSWER_REUSE_MS) {
      answers.delete(report)
    }
  }
  return answers
}

/** The stale finished-turn report and its terminal, or null. A running turn is left to go stale: a
 *  hung one has a live process too. */
function restingReport(
  { binding, activity, clock }: FleetAgentStatusEvidence,
  now: number
): { handle: string; key: string } | null {
  if (
    binding.kind === 'unresolved' ||
    activity.state !== 'done' ||
    activity.connectionId !== null ||
    activity.restoredUnconfirmed ||
    activity.providerSessionOnly ||
    now - clock.at <= AGENT_STATUS_STALE_AFTER_MS
  ) {
    return null
  }
  const { terminalHandle: handle, paneKey, processIncarnation } = binding
  return { handle, key: JSON.stringify([handle, paneKey, processIncarnation, clock.at]) }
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
  const answers = currentAnswers(runtime, now)
  const resting = new Map<FleetAgentStatusEvidence, string>()
  const unanswered = new Map<string, { handle: string; reportedAt: number }>()
  for (const evidence of statuses) {
    const report = restingReport(evidence, now)
    if (!report || !handles.has(report.handle)) {
      continue
    }
    resting.set(evidence, report.key)
    if (!answers.has(report.key)) {
      unanswered.set(report.key, { handle: report.handle, reportedAt: evidence.clock.at })
    }
  }
  if (resting.size === 0) {
    return statuses
  }
  if (unanswered.size > 0) {
    const checked = await mapWithConcurrency(
      [...unanswered],
      PROBE_CONCURRENCY,
      async ([key, { handle, reportedAt }]) => {
        // The process read runs on this thread, so many resting workers must not read back to back.
        await yieldToEventLoop()
        const presence = await runtime.parts.agents
          .checkTerminalAgentPresence(handle, reportedAt)
          .catch(() => 'unverifiable' as const)
        return { key, live: presence === 'live' }
      }
    )
    // The check reads whatever the pane runs by then, so it answers only for a report still current.
    const current = new Set(
      runtime.parts.orchestration
        .getOrchestrationFleetAgentStatusSnapshot()
        .map((evidence) => restingReport(evidence, now)?.key)
    )
    for (const { key, live } of checked) {
      if (current.has(key)) {
        answers.set(key, { live, checkedAt: now })
      }
    }
  }
  return statuses.map((evidence) => {
    const answer = answers.get(resting.get(evidence) ?? '')
    return answer?.live ? { ...evidence, processConfirmedAt: answer.checkedAt } : evidence
  })
}
