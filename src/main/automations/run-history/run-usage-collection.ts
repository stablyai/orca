import type { AutomationUsageClient } from '../../../shared/backend/backend-service-contract'
import type { Automation } from '../../../shared/automations/automation-definition'
import type {
  AutomationRun,
  AutomationRunUsage
} from '../../../shared/automations/history/automation-run'
import { agentSessionProviderHandleChainHead } from '../../../shared/agent-session/lifecycle/provider-handles/agent-session-provider-handle'
import type { Store } from '../../persistence/loading-store/store'
import { AutomationRunNotFoundError } from '../../persistence/scheduling-automations/automation-run-update-guard'
import { readAgentSessionRecordStore } from '../../runtime/orchestration/addressing/session-lineage/structured-session-lineage'
import type { AutomationRunWriter } from './run-writer'

function createUnavailableAutomationUsage(
  collectedAt: number,
  provider: AutomationRunUsage['provider'],
  unavailableReason: AutomationRunUsage['unavailableReason'],
  unavailableMessage: string
): AutomationRunUsage {
  return {
    status: 'unavailable',
    provider,
    model: null,
    inputTokens: null,
    outputTokens: null,
    cacheReadTokens: null,
    cacheWriteTokens: null,
    reasoningOutputTokens: null,
    totalTokens: null,
    estimatedCostUsd: null,
    estimatedCostSource: null,
    providerSessionId: null,
    attribution: null,
    collectedAt,
    unavailableReason,
    unavailableMessage
  }
}

function getAutomationUsageProvider(
  automation: Automation | undefined
): AutomationRunUsage['provider'] {
  if (automation?.agentId === 'codex') {
    return 'codex'
  }
  if (automation?.agentId === 'claude') {
    return 'claude'
  }
  return null
}

export async function collectAutomationRunUsage({
  automation,
  run,
  claudeUsage,
  codexUsage
}: {
  automation: Automation | undefined
  run: AutomationRun
  claudeUsage: AutomationUsageClient | null
  codexUsage: AutomationUsageClient | null
}): Promise<AutomationRunUsage> {
  const collectedAt = Date.now()
  const unavailable = (
    provider: AutomationRunUsage['provider'],
    unavailableReason: AutomationRunUsage['unavailableReason'],
    unavailableMessage: string
  ): AutomationRunUsage =>
    createUnavailableAutomationUsage(collectedAt, provider, unavailableReason, unavailableMessage)

  if (!automation || run.status !== 'completed') {
    return unavailable(
      getAutomationUsageProvider(automation),
      'run_not_finished',
      'Usage is only collected for completed automation runs.'
    )
  }
  if (automation.executionTargetType === 'ssh') {
    return unavailable(
      getAutomationUsageProvider(automation),
      'remote_usage_unavailable',
      'Remote automation usage is not available from local usage logs.'
    )
  }
  // The chat that actually ran can belong to this occurrence's backup.
  const record =
    run.sessionKind === 'chat' && run.chatSessionId
      ? readAgentSessionRecordStore()?.getRecord(run.chatSessionId)
      : undefined
  const agent = record?.provider ?? automation.agentId
  const resolveProviderSessionId = () =>
    record
      ? (agentSessionProviderHandleChainHead(record.providerHandleChain)?.handle.nativeId ?? null)
      : null
  if (agent === 'claude') {
    if (!claudeUsage) {
      return unavailable('claude', 'scan_failed', 'Claude usage store is unavailable.')
    }
    return claudeUsage
      .getAutomationRunUsage({
        worktreeId: run.workspaceId,
        terminalSessionId: run.terminalSessionId,
        providerSessionId: resolveProviderSessionId(),
        startedAt: run.startedAt,
        completedAt: collectedAt
      })
      .catch(() =>
        unavailable('claude', 'scan_failed', 'Claude usage was unavailable when this run finished.')
      )
  }
  if (agent === 'codex') {
    if (!codexUsage) {
      return unavailable('codex', 'scan_failed', 'Codex usage store is unavailable.')
    }
    return codexUsage
      .getAutomationRunUsage({
        worktreeId: run.workspaceId,
        terminalSessionId: run.terminalSessionId,
        providerSessionId: resolveProviderSessionId(),
        startedAt: run.startedAt,
        completedAt: collectedAt
      })
      .catch(() =>
        unavailable('codex', 'scan_failed', 'Codex usage was unavailable when this run finished.')
      )
  }
  return unavailable(null, 'provider_unsupported', 'This agent does not report usage to Orca yet.')
}

export async function writeAutomationRunUsage(input: {
  store: Store
  runs: AutomationRunWriter
  run: AutomationRun
  claudeUsage: AutomationUsageClient | null
  codexUsage: AutomationUsageClient | null
}): Promise<AutomationRun> {
  const { store, run } = input
  const usage = await collectAutomationRunUsage({
    automation: store.listAutomations().find((entry) => entry.id === run.automationId),
    run,
    claudeUsage: input.claudeUsage,
    codexUsage: input.codexUsage
  })
  // Retention may prune the finalized run while usage collection awaits.
  try {
    return await input.runs.updateRun({
      runId: run.id,
      expectedAutomationId: run.automationId,
      status: run.status,
      workspaceId: run.workspaceId,
      terminalSessionId: run.terminalSessionId,
      usage,
      error: run.error
    })
  } catch (error) {
    if (error instanceof AutomationRunNotFoundError) {
      return run
    }
    throw error
  }
}
