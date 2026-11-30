import {
  parseOrcaSessionAddress,
  type OrcaSessionId
} from '../../../shared/agent-session/identity/orca-session-address'
import { getStructuredAgentSessionHost } from '../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import { currentRunCoordinatorOrcaSessionId } from './db/runs/run-coordinator-orca-session'
import type { AgentJournalCursor } from '../../../shared/agent-session/journal/agent-session-journal-identity'

import {
  eligible,
  transferQuotaCoordinator,
  type QuotaRuntime,
  type Nomination
} from './coordinator-quota-transfer'
const armed = new WeakMap<QuotaRuntime, Map<string, () => void>>()

/** Local, one-shot and memory-only: neither restart nor the new coordinator inherits consent. */
export function nominateQuotaStandby(
  runtime: QuotaRuntime,
  runId: string,
  owner: OrcaSessionId | null,
  address: string
): void {
  const host = getStructuredAgentSessionHost()
  const db = runtime.getOrchestrationDb()
  const run = db.getRun(runId)
  if (
    !host ||
    !owner ||
    !run ||
    run.legacy !== 0 ||
    currentRunCoordinatorOrcaSessionId(run) !== owner
  ) {
    throw new Error('Quota failover requires the current local structured-chat Run coordinator.')
  }
  let registrations = armed.get(runtime)
  if (!registrations) {
    registrations = new Map()
    armed.set(runtime, registrations)
  }
  if (address === 'off') {
    registrations.get(runId)?.()
    registrations.delete(runId)
    return
  }
  const standby = parseOrcaSessionAddress(address)
  if (
    !standby ||
    standby === owner ||
    !eligible(host, runtime, standby, true) ||
    !eligible(host, runtime, owner, false)
  ) {
    throw new Error(
      'Nominate a different, idle, existing local Claude or Codex chat with no Run or Dispatch.'
    )
  }
  const baseline: { cursor?: AgentJournalCursor } = {}
  host.observeConversationPublications(owner, {
    next: (hint) => {
      baseline.cursor = hint.cursor
    },
    error: () => {}
  })()
  if (!baseline.cursor) {
    throw new Error('The coordinator journal is unavailable.')
  }
  const nomination: Nomination = {
    runId,
    generation: run.consumer_generation,
    owner,
    standby,
    ownerFence: host.deps.store.getRecord(owner)!.lease.runtimeFence,
    standbyFence: host.deps.store.getRecord(standby)!.lease.runtimeFence,
    armedAt: Date.now(),
    after: baseline.cursor,
    cancelled: false
  }
  registrations.get(runId)?.()
  const stop = host.subscribeTurnCompletions({
    id: `coordinator-quota-failover:${runId}`,
    includeHeld: true,
    emit: (event) => {
      if (
        event.type !== 'completion' ||
        event.completion.sessionId !== owner ||
        !event.completion.journalCursor ||
        event.completion.journalCursor.epoch !== nomination.after.epoch ||
        event.completion.journalCursor.sequence <= nomination.after.sequence ||
        event.completion.outcome !== 'failure'
      ) {
        return
      }
      void transferQuotaCoordinator(runtime, host, nomination, event.completion)
        .catch((error: unknown) => {
          host.deps.logger.warn('Coordinator quota handoff needs manual recovery', {
            scope: 'coordinator-quota-failover',
            error
          })
        })
        .finally(() => {
          if (!nomination.consumed) {
            return
          }
          stop()
          if (registrations.get(runId) === cancel) {
            registrations.delete(runId)
          }
        })
    }
  })
  const cancel = () => {
    nomination.cancelled = true
    stop()
  }
  registrations.set(runId, cancel)
}
