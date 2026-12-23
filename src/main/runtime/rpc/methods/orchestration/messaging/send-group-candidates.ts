import type { OrchestrationDb } from '../../../../orchestration/db/orchestration-db'
import type { OrcaRuntimeService } from '../../../../orca-runtime'
import { OrchestrationError } from '../../../../orchestration/orchestration-error'
import { parseTopicGroupAddress } from '../../../../orchestration/addressing/groups/topic-protocol'
import { isEquivalentPaneKey } from '../../../../orchestration/db/pane-key-match'
import type { OrchestrationAddressableAgent } from '../../../../orchestration/addressing/groups/structured-worker-group-addressing'
import type { SendRecipientWarning } from './send-recipient-warning'

export type GroupAgentSnapshot = OrchestrationAddressableAgent & { tabId?: string; leafId?: string }

export type GroupCandidate = OrchestrationAddressableAgent & {
  mailbox?: { to: string; runId: string }
}

/** Verify the sender holds an active Dispatch in the audience Run whose Task grants topic publication. */
export function assertTopicPublisherAuthorized(args: {
  db: OrchestrationDb
  from: string
  senderPaneKey: string | undefined
  runId: string
  topic: string
}): void {
  const { db, from, senderPaneKey, runId, topic } = args
  const publisher = db.getActiveDispatchForIdentity(from, senderPaneKey)
  if (
    !publisher ||
    publisher.run_id !== runId ||
    !db.taskPublishesTopic(publisher.task_id, topic)
  ) {
    throw new OrchestrationError(
      'topic_publish_not_allowed',
      `${from} is not an active publisher for topic ${topic} in Run ${runId}.`
    )
  }
}

/** Resolve live Run-scoped group candidates, prefiltering subscribers for `@topic:<name>`. */
export function listRunGroupCandidates(args: {
  db: OrchestrationDb
  runtime: OrcaRuntimeService
  senderRunId: string
  groupAddress: string
  agents: readonly GroupAgentSnapshot[]
  warnings: SendRecipientWarning[]
}): GroupCandidate[] {
  const { db, runtime, senderRunId, groupAddress, agents, warnings } = args
  const topic = parseTopicGroupAddress(groupAddress)
  const subscriberTaskIds = topic
    ? new Set(db.listTopicSubscriberTaskIds(senderRunId, topic))
    : undefined
  const live = db
    .listWorkerTerminalResources({ runId: senderRunId })
    .filter((row) => row.dispatchStatus === 'pending' || row.dispatchStatus === 'dispatched')
    .filter((row) => !subscriberTaskIds || subscriberTaskIds.has(row.taskId))
  // A federated worker reads relayed control mail, not this database's Dispatch mailbox.
  const federated = new Set(
    db.listFederatedDispatchesByIds(live.map((row) => row.dispatchId)).map((row) => row.dispatch_id)
  )
  const identityByHandle = new Map(agents.map((agent) => [agent.handle, agent.agentIdentity]))
  return live.flatMap((row) => {
    const to = `dispatch:${row.dispatchId}`
    if (federated.has(row.dispatchId)) {
      // Topic membership is task policy, so unlike identity groups it is known even for remote workers.
      if (groupAddress.toLowerCase() === '@all' || topic !== undefined) {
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
    // Nested coordinators consume their child Run mailbox, not their parent Dispatch mailbox (including parent-Run topic subscriptions).
    const coordinated = paneKey ? db.getCurrentRunForPane(paneKey) : undefined
    if (coordinated?.id === row.runId) {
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
        mailbox: coordinated
          ? { to: `run:${coordinated.id}`, runId: coordinated.id }
          : { to, runId: row.runId }
      }
    ]
  })
}
