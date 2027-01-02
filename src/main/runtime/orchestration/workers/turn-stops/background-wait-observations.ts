import type { AgentStatusIpcPayload } from '#shared/agent-status/contracts/agent-status-ipc-payload'
import { terminalRequestError } from './terminal-request-error'
import type { WorkerObservation } from './worker-presence-report'
import { failedLeadTurnFence } from './worker-turn-stop-report'

/** What a worker's pane shows of its background work, as sent from `from`. */
export type WorkerObservationFrom = (from: string) => WorkerObservation

export function failedLeadTurnObservation(
  paneKey: string,
  row: AgentStatusIpcPayload,
  since: number,
  options?: Parameters<typeof terminalRequestError>[1]
): WorkerObservationFrom {
  const fence = failedLeadTurnFence(since)
  const requestError = terminalRequestError(row, options)
  return (from) => ({
    presence: 'at-rest',
    fence,
    legacyStopKey: `${paneKey}:${fence}`,
    rest: {
      from,
      reason: 'errored',
      turnStartedAt: row.turnStartedAt,
      lastOutput: requestError ? undefined : row.lastAssistantMessage,
      ...(requestError ? { requestError } : {})
    }
  })
}

export function backgroundWaitObservation(
  paneKey: string,
  row: AgentStatusIpcPayload | null,
  wait: { since: number; commands: string[] }
): WorkerObservationFrom {
  return (from) => ({
    presence: 'at-rest',
    // The turn end names the wait: a restart that remints the process id is the same wait.
    fence: `background:${wait.since}`,
    legacyStopKey: `${paneKey}:background:${wait.since}`,
    rest: {
      from,
      reason: 'background-wait',
      backgroundWait: { ...wait, paneKey, ...(row?.structuredHost ? { chat: true } : {}) },
      lastOutput: row?.lastAssistantMessage,
      turnStartedAt: row?.turnStartedAt
    }
  })
}

export function backgroundEndedObservation(
  paneKey: string,
  row: AgentStatusIpcPayload,
  since: number,
  lastOutput = row.lastAssistantMessage
): WorkerObservationFrom {
  return (from) => ({
    presence: 'at-rest',
    fence: `background-ended:${since}`,
    legacyStopKey: `${paneKey}:background-ended:${since}`,
    rest: {
      from,
      reason: 'finished',
      chat: true,
      lastOutput,
      turnStartedAt: row.turnStartedAt
    }
  })
}
