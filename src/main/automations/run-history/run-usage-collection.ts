import type {
  AutomationUsageClient,
  AutomationUsageInput
} from '#shared/backend/backend-service-contract'
import type { Automation } from '#shared/automations/automation-definition'
import {
  automationRunTurnEnded,
  type AutomationRun,
  type AutomationRunUsage
} from '#shared/automations/history/automation-run'
import { agentSessionProviderHandleChainHead } from '#shared/agent-session/lifecycle/provider-handles/agent-session-provider-handle'
import type { Store } from '../../persistence/loading-store/store'
import { AutomationRunNotFoundError } from '../../persistence/scheduling-automations/automation-run-update-guard'
import { readAgentSessionRecordStore } from '../../runtime/orchestration/addressing/session-lineage/structured-session-lineage'
import type { AutomationRunWriter } from './run-writer'
import { withoutPartialUsage } from './moved-run-usage'

/**
 * A chat run's record names the agent it ran on, which its automation (or bot) may have switched
 * since, and the provider's session id, which the usage index keys exactly (#55925).
 */
function resolveRunUsageSource(
  run: AutomationRun,
  automation: Automation
): { agent: string; providerSessionId: string | null } {
  const record =
    run.sessionKind === 'chat' && run.chatSessionId
      ? readAgentSessionRecordStore()?.getRecord(run.chatSessionId)
      : null
  if (!record) {
    return { agent: automation.agentId, providerSessionId: null }
  }
  return {
    agent: record.provider,
    providerSessionId:
      agentSessionProviderHandleChainHead(record.providerHandleChain)?.handle.nativeId ?? null
  }
}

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

function getAutomationUsageProvider(agent: string | undefined): AutomationRunUsage['provider'] {
  return agent === 'codex' || agent === 'claude' ? agent : null
}

export async function collectAutomationRunUsage({
  automation,
  run,
  claudeChatTurn,
  claudeUsage,
  codexUsage
}: {
  automation: Automation | undefined
  run: AutomationRun
  claudeChatTurn?: AutomationUsageInput['claudeChatTurn']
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

  if (!automation || !automationRunTurnEnded(run)) {
    return unavailable(
      getAutomationUsageProvider(automation?.agentId),
      'run_not_finished',
      'Usage is only collected for completed automation runs.'
    )
  }
  const { agent, providerSessionId } = resolveRunUsageSource(run, automation)
  const provider = getAutomationUsageProvider(agent)
  if (automation.executionTargetType === 'ssh') {
    return unavailable(
      provider,
      'remote_usage_unavailable',
      'Remote automation usage is not available from local usage logs.'
    )
  }
  if (provider === 'claude') {
    if (!claudeUsage) {
      return unavailable('claude', 'scan_failed', 'Claude usage store is unavailable.')
    }
    const requireChatTurn =
      run.sessionKind === 'chat' && (automation.reuseSession || automation.bot?.runsIn === 'chat')
    return claudeUsage
      .getAutomationRunUsage({
        worktreeId: run.workspaceId,
        terminalSessionId: run.terminalSessionId,
        providerSessionId,
        startedAt: run.startedAt,
        completedAt: collectedAt,
        ...(requireChatTurn ? { claudeChatTurn: claudeChatTurn ?? null } : {})
      })
      .catch(() =>
        unavailable('claude', 'scan_failed', 'Claude usage was unavailable when this run finished.')
      )
  }
  if (provider === 'codex') {
    if (!codexUsage) {
      return unavailable('codex', 'scan_failed', 'Codex usage store is unavailable.')
    }
    return codexUsage
      .getAutomationRunUsage({
        worktreeId: run.workspaceId,
        terminalSessionId: run.terminalSessionId,
        providerSessionId,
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
  claudeChatTurn?: AutomationUsageInput['claudeChatTurn']
  claudeUsage: AutomationUsageClient | null
  codexUsage: AutomationUsageClient | null
  changedAgent?: true
}): Promise<AutomationRun> {
  const { store, run } = input
  const usage = await collectAutomationRunUsage({
    automation: store.listAutomations().find((entry) => entry.id === run.automationId),
    run,
    claudeChatTurn: input.claudeChatTurn,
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
      usage: withoutPartialUsage(run, usage, input.changedAgent),
      error: run.error
    })
  } catch (error) {
    if (error instanceof AutomationRunNotFoundError) {
      return run
    }
    throw error
  }
}
