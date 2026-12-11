import type {
  MessagePriority,
  MessageType
} from '../../../../orchestration/db/orchestration-records'
import type { OrchestrationDb } from '../../../../orchestration/db/orchestration-db'
import type { OrcaRuntimeService } from '../../../../orca-runtime'
import { OrchestrationError } from '../../../../orchestration/orchestration-error'
import { resolveGroupAddress } from '../../../../orchestration/addressing/groups/group-addressing'
import { isEquivalentPaneKey } from '../../../../orchestration/db/pane-key-match'
import {
  resolveBareOrchestrationRecipient,
  type BareRecipientResolution,
  type SendRecipientWarning
} from './recipient-routing'
import {
  listAddressableStructuredWorkers,
  type OrchestrationAddressableAgent
} from '../../../../orchestration/addressing/groups/structured-worker-group-addressing'
import { legacyWorkerDeliveryContract } from '../routing'
import { exposeMessages } from './mailbox-message-receipt'
import { recordReceiptBeforeNudge } from './mutation-replay-nudge'
import {
  isLegacyAttachmentRefusal,
  legacyAttachmentError
} from './legacy-attachment-recipient-refusal'
import { armStrandedGroupMessages } from './send-delivery-hold'
import {
  assertGroupRecipientsReachable,
  filterReadableGroupRecipients
} from './send-delivery-admission'
import { assertHierarchyGroupSendAllowed } from '../../../../orchestration/charts/chart-group-send-policy'

import type { SendParams } from './send-params'
import type { OrchestrationPartyIdentity as OrchestrationCallerIdentity } from '../../../../../../shared/orchestration/mailbox/orchestration-party-identity'
import type { z } from 'zod'

type SendParamsInput = z.infer<typeof SendParams>
type SendReceipt = <T extends object>(receipt: T) => T & { warnings?: SendRecipientWarning[] }

type GroupAgentSnapshot = OrchestrationAddressableAgent & { tabId?: string; leafId?: string }

type GroupCandidate = OrchestrationAddressableAgent & { mailbox?: { to: string; runId: string } }

// Status reads for a candidate set that keeps changing during them, at most this many.
const MAX_STATUS_READS = 3

function listRunGroupCandidates(args: {
  db: OrchestrationDb
  runtime: OrcaRuntimeService
  senderRunId: string
  groupAddress: string
  agents: readonly GroupAgentSnapshot[]
  warnings: SendRecipientWarning[]
}): GroupCandidate[] {
  const { db, runtime, senderRunId, groupAddress, agents, warnings } = args
  const live = db
    .listWorkerTerminalResources({ runId: senderRunId })
    .filter((row) => row.dispatchStatus === 'pending' || row.dispatchStatus === 'dispatched')
  // A federated worker reads relayed control mail, not this database's Dispatch mailbox.
  const federated = new Set(
    db.listFederatedDispatchesByIds(live.map((row) => row.dispatchId)).map((row) => row.dispatch_id)
  )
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

export async function sendGroupMessage(args: {
  params: SendParamsInput
  runtime: OrcaRuntimeService
  db: OrchestrationDb
  from: string
  groupAddress: string
  sender: OrchestrationCallerIdentity
  senderPaneKey: string | undefined
  senderRunId: string | undefined
  explicitRunId: string | undefined
  legacyCoordinatorRunId: string | undefined
  revalidateLegacyCoordinator: (() => string) | undefined
  recordMutationReceipt: ((receipt: unknown) => void) | undefined
  withSendWarnings: SendReceipt
}): Promise<unknown> {
  const { params, runtime, db, from, groupAddress, sender } = args
  // Audience follows the sender's binding, never a caller-supplied message Run or payload.
  function resolveAudienceRunId(): string {
    const coordinated =
      (args.explicitRunId ? db.getCoordinatedRun(sender, args.explicitRunId) : undefined) ??
      db.getCurrentRunForCoordinator(sender)
    const runId =
      coordinated?.id ??
      db.getActiveDispatchForIdentity(from, args.senderPaneKey)?.run_id ??
      args.legacyCoordinatorRunId
    if (!runId) {
      throw new OrchestrationError(
        'invalid_argument',
        `${groupAddress} addresses the sender's Run, and ${from} is not bound to one. Send to run:<id> or dispatch:<id> instead.`
      )
    }
    if (args.explicitRunId && args.explicitRunId !== runId) {
      throw new OrchestrationError(
        'invalid_argument',
        `${groupAddress} addresses Run ${runId}, not explicitly requested Run ${args.explicitRunId}.`
      )
    }
    return runId
  }

  // `@worktree:<id>` names one workspace explicitly; every other group means the sender's Run.
  const worktreeGroup = groupAddress.toLowerCase().startsWith('@worktree:')
  let audienceRunId = worktreeGroup ? undefined : resolveAudienceRunId()
  let agents: GroupAgentSnapshot[] = []
  if (worktreeGroup || !['@all', '@idle'].includes(groupAddress.toLowerCase())) {
    const { terminals } = await runtime.listTerminals(undefined, undefined, {
      includeVisualLayouts: false
    })
    agents = [...terminals, ...listAddressableStructuredWorkers(db)]
  }
  // Authority, audience and candidates are read after the last wait, before any effect.
  function selectCandidates(): {
    candidates: GroupCandidate[]
    groupWarnings: SendRecipientWarning[]
  } {
    args.revalidateLegacyCoordinator?.()
    if (!worktreeGroup) {
      audienceRunId = resolveAudienceRunId()
    }
    const groupWarnings: SendRecipientWarning[] = []
    const candidates: GroupCandidate[] =
      worktreeGroup || !audienceRunId
        ? agents
        : listRunGroupCandidates({
            db,
            runtime,
            senderRunId: audienceRunId,
            groupAddress,
            agents,
            warnings: groupWarnings
          })
    return { candidates, groupWarnings }
  }
  let { candidates, groupWarnings } = selectCandidates()
  // A structured worker's status comes from its journal, which may need opening; candidates found
  // during that wait need their own, so every status is read again with them.
  let statuses = new Map<string, string | null>()
  for (let attempt = 0; groupAddress.toLowerCase() === '@idle'; attempt++) {
    if (attempt === MAX_STATUS_READS) {
      throw new OrchestrationError(
        'terminal_not_found',
        `The recipients of ${groupAddress} kept changing while their status was read. No message was sent.`
      )
    }
    statuses = new Map(
      await Promise.all(
        candidates.map(
          async (candidate) =>
            [candidate.handle, await runtime.getAgentStatusForHandle(candidate.handle)] as const
        )
      )
    )
    ;({ candidates, groupWarnings } = selectCandidates())
    if (candidates.every((candidate) => statuses.has(candidate.handle))) {
      break
    }
  }
  const handles = resolveGroupAddress(
    groupAddress,
    from,
    candidates,
    (handle: string) => statuses.get(handle) ?? null
  )
  if (handles.length === 0) {
    // Preserve the recovery addresses even when every worker was skipped.
    const skipped = groupWarnings.map((warning) => warning.message).join(' ')
    throw new OrchestrationError(
      'terminal_not_found',
      `No recipients resolved for group address: ${groupAddress}${skipped ? ` ${skipped}` : ''}`
    )
  }

  const legacyAdoptedMailboxOwner = db.getLegacyAdoptedRunMailboxOwner()
  const resolvedRecipients = handles.map((handle): BareRecipientResolution => {
    const mailbox = candidates.find((candidate) => candidate.handle === handle)?.mailbox
    return mailbox
      ? { ok: true, to: mailbox.to, runId: mailbox.runId }
      : resolveBareOrchestrationRecipient({
          runtime,
          db,
          handle,
          senderRunId: args.senderRunId,
          explicitRunId: args.explicitRunId,
          legacyAdoptedMailboxOwner
        })
  })
  const deliverableRecipients = resolvedRecipients.filter(
    (recipient): recipient is BareRecipientResolution & { ok: true } => recipient.ok
  )
  const senderRecipient = resolveBareOrchestrationRecipient({
    runtime,
    db,
    handle: from,
    senderRunId: args.senderRunId,
    legacyAdoptedMailboxOwner
  })
  const senderMailboxKey = senderRecipient.ok
    ? `${senderRecipient.runId ?? ''}\u0000${senderRecipient.to}`
    : undefined
  const uniqueRecipients = filterReadableGroupRecipients(
    { runtime, db, senderMailboxKey, warnings: groupWarnings, messageType: params.type },
    deliverableRecipients
  )
  if (uniqueRecipients.length === 0) {
    // A member another Orca's Task holds names where its mail goes; say that instead of no recipient.
    const legacy = resolvedRecipients.flatMap((resolution) =>
      !resolution.ok && isLegacyAttachmentRefusal(resolution) ? [resolution] : []
    )
    if (legacy.length > 0) {
      const message = legacy.map((resolution) => resolution.message).join(' ')
      throw legacyAttachmentError({ code: legacy[0].code, message }, 'Nothing was sent.')
    }
    assertGroupRecipientsReachable(groupWarnings)
    throw new OrchestrationError(
      'terminal_not_found',
      `No recipient of ${groupAddress} resolved to a live terminal or durable Run/Dispatch mailbox.`
    )
  }

  const threadId = params.threadId ?? `thread_${Date.now()}`
  const senderDispatchId = db.getActiveDispatchForIdentity(from, args.senderPaneKey)?.id
  assertHierarchyGroupSendAllowed(db, {
    runId: audienceRunId ?? args.senderRunId,
    fromHandle: from,
    senderDispatchId,
    senderSessionId: sender.orcaSessionId,
    groupAddress,
    messageType: params.type,
    recipients: uniqueRecipients
  })
  const messages = db.insertMessages(
    uniqueRecipients.map((resolution) => ({
      from,
      to: resolution.to,
      subject: params.subject,
      body: params.body,
      type: params.type as MessageType,
      priority: params.priority as MessagePriority,
      threadId,
      payload: params.payload,
      senderPaneKey: args.senderPaneKey,
      senderDispatchId,
      runId: resolution.runId,
      deliveryContract: legacyWorkerDeliveryContract(
        runtime,
        resolution.runId ?? args.legacyCoordinatorRunId,
        resolution.to
      ),
      // A group send reaches many mailboxes at once; it hands work to no one chat.
      delegation: false
    }))
  )
  groupWarnings.push(
    ...resolvedRecipients.flatMap((resolution) =>
      resolution.ok ? (resolution.warning ? [resolution.warning] : []) : [resolution.warning]
    )
  )
  const receipt = {
    messages: exposeMessages(messages),
    recipients: messages.length,
    ...(groupWarnings.length > 0 ? { warnings: groupWarnings } : {})
  }
  return recordReceiptBeforeNudge(args.recordMutationReceipt, receipt, () => {
    for (const message of messages) {
      runtime.notifyMessageArrived(message.to_handle, message.type)
    }
    armStrandedGroupMessages(runtime, db, messages)
  })
}
