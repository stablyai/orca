import { defineOrchestrationMethod } from '../../rpc/methods/orchestration/access/orchestration-method-access'
import { FederationWorkerUsageParams } from '#shared/rpc-contract/orchestration/orchestration-federation-control-params'
import type { AutomationRunUsage } from '#shared/automations/history/automation-run'
import {
  agentUsageProvider,
  collectAgentWindowUsage,
  unavailableAgentUsage,
  type AgentUsageClients
} from '../../../usage/agent-window/agent-window-usage'
import { requireHomeAttachment } from './federation-attachment-observation'
import type { OrchestrationDbConnection } from '../db/orchestration-db'
import type { RemoteDispatchAttachmentRow } from '../db/orchestration-records'
import { orchestrationReader } from '../db/reader-worker/orchestration-reader-client'
import {
  BEFORE_BRIEF_STAGES,
  SESSION_METER_TAIL_MS,
  settledScanFloor
} from '../workers/usage/worker-dispatch-usage-summary'
import { sharedSessionUsage } from '../workers/usage/worker-usage-recorder'

/** Start stages a federated attachment can fail in before any agent got its brief; a worktree kept
 *  from such a start holds only earlier sessions. A failed `dispatch_input` may have refused the
 *  write before any of the brief went in, so it is not taken as delivered either. */
const FEDERATED_BEFORE_BRIEF_STAGES = new Set([
  'worktree_create',
  'worktree_resolve',
  'dispatch_input',
  ...BEFORE_BRIEF_STAGES
])

/** Whether an agent took this attachment's brief, so its worktree's sessions may be its own. */
export function federatedAttachmentRanAgent(
  attachment: Pick<RemoteDispatchAttachmentRow, 'state' | 'stage' | 'worktree_id'>
): boolean {
  return (
    attachment.worktree_id !== null &&
    !(attachment.state === 'failed' && FEDERATED_BEFORE_BRIEF_STAGES.has(attachment.stage))
  )
}

/** This server's usage for an attachment's worker, unknown when its terminal also served another
 *  Dispatch: Claude's and Codex's stores only total a whole session. */
export async function collectAttachmentUsage(
  connection: OrchestrationDbConnection,
  clients: AgentUsageClients | null,
  attachment: RemoteDispatchAttachmentRow,
  window: {
    agent: string
    startedAt: number | null
    completedAt: number | null
    nextStartedAt?: number | null
  }
): Promise<AutomationRunUsage> {
  if (!federatedAttachmentRanAgent(attachment)) {
    return unavailableAgentUsage(
      Date.now(),
      agentUsageProvider(window.agent),
      'no_matching_session',
      'This worker never started an agent.'
    )
  }
  const usage = await collectAgentWindowUsage(
    window.agent,
    {
      worktreeId: attachment.worktree_id,
      terminalSessionId: null,
      providerSessionId: null,
      startedAt: window.startedAt,
      completedAt: window.completedAt,
      nextStartedAt: window.nextStartedAt ?? null,
      scanStartedAfter: settledScanFloor(window.completedAt)
    },
    clients ?? { claudeUsage: null, codexUsage: null }
  )
  const { provider } = usage
  if (usage.status !== 'known' || (provider !== 'claude' && provider !== 'codex')) {
    return usage
  }
  // After collecting, so a Dispatch admitted meanwhile counts too.
  const shared = await orchestrationReader().read(connection, 'remoteAttachmentSharesTerminal', {
    dispatchId: attachment.dispatch_id,
    until: window.completedAt === null ? null : window.completedAt + SESSION_METER_TAIL_MS
  })
  return shared ? sharedSessionUsage(provider) : usage
}

/** A paired home's settled worker Dispatch that ran on this server: its usage, from this server's
 *  usage logs, over the window the home names. The home records it on its own Dispatch. */
export const ORCHESTRATION_FEDERATION_WORKER_USAGE_METHOD = defineOrchestrationMethod({
  name: 'orchestration.federationWorkerUsage',
  access: { kind: 'localOnly', targets: { dispatchId: 'dispatch' } },
  permission: 'workspace',
  share: 'not-shared',
  callers: { phone: 'refused', teammate: 'refused' },
  params: FederationWorkerUsageParams,
  handler: async (
    params,
    { runtime, authenticatedCallerFingerprint }
  ): Promise<AutomationRunUsage> => {
    const attachment = requireHomeAttachment(
      runtime,
      params.dispatchId,
      authenticatedCallerFingerprint
    )
    return collectAttachmentUsage(
      runtime.parts.orchestration.getOrchestrationDb(),
      runtime.parts.orchestration.agentUsageClients(),
      attachment,
      params
    )
  }
})
