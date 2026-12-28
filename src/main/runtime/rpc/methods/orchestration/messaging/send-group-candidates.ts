import type { OrchestrationDb } from '../../../../orchestration/db/orchestration-db'
import type { OrcaRuntimeService } from '../../../../orca-runtime'
import type { OrchestrationAddressableAgent } from '../../../../orchestration/addressing/groups/structured-worker-group-addressing'
import { isEquivalentPaneKey } from '../../../../orchestration/db/pane-key-match'
import type { SendRecipientWarning } from './send-recipient-warning'

export type GroupAgentSnapshot = OrchestrationAddressableAgent & { tabId?: string; leafId?: string }

export type GroupCandidate = OrchestrationAddressableAgent & {
  mailbox?: { to: string; runId: string; redirectedDispatchId?: string }
}

export function listRunGroupCandidates(args: {
  db: OrchestrationDb
  runtime: OrcaRuntimeService
  senderRunId: string
  groupAddress: string
  agents: readonly GroupAgentSnapshot[]
  warnings: SendRecipientWarning[]
}): GroupCandidate[] {
  const { db, runtime, senderRunId, groupAddress, agents, warnings } = args
  const live = db.terminalListing
    .listWorkerTerminalResources({ runId: senderRunId })
    .filter((row) => row.dispatchStatus === 'pending' || row.dispatchStatus === 'dispatched')
  // A federated worker reads relayed control mail, not this database's Dispatch mailbox.
  const relayed = db.federatedDispatches.listFederatedDispatchesByIds(live.map((r) => r.dispatchId))
  const federated = new Set(relayed.map((row) => row.dispatch_id))
  const identityByHandle = new Map(agents.map((agent) => [agent.handle, agent.agentIdentity]))
  return live.flatMap((row) => {
    const to = `dispatch:${row.dispatchId}`
    if (federated.has(row.dispatchId)) {
      // Remote identity and status are unknown, so only @all establishes membership.
      if (groupAddress.toLowerCase() === '@all') {
        warnings.push({
          code: 'recipient_unreachable',
          recipient: to,
          message: `${to} runs on a remote Orca server; group fan-out does not relay there. Send --to ${to} instead.`
        })
      }
      return []
    }
    const paneKey =
      row.paneKey ??
      (row.agentTerminalHandle ? runtime.getLiveTerminalPaneKey(row.agentTerminalHandle) : null)
    const handle =
      (paneKey ? runtime.getTerminalHandleForPaneKey(paneKey) : null) ??
      row.agentTerminalHandle ??
      to
    // Nested coordinators consume their child Run mailbox, not their parent Dispatch mailbox.
    const runId = paneKey ? db.runs.getCurrentRunForPane(paneKey)?.id : undefined
    if (runId === row.runId) {
      return []
    }
    // Discovery can precede a handle remint; the pane still owns the captured identity.
    const agentIdentity =
      identityByHandle.get(handle) ??
      agents.find(
        (agent) =>
          paneKey &&
          agent.tabId &&
          agent.leafId &&
          isEquivalentPaneKey(`${agent.tabId}:${agent.leafId}`, paneKey)
      )?.agentIdentity
    return [
      {
        handle,
        worktreeId: row.worktreeId ?? '',
        ...(agentIdentity ? { agentIdentity } : {}),
        mailbox: runId
          ? { to: `run:${runId}`, runId, redirectedDispatchId: row.dispatchId }
          : { to, runId: row.runId }
      }
    ]
  })
}
