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
import {
  agentUsageProvider,
  collectAgentWindowUsage,
  unavailableAgentUsage
} from '../../usage/agent-window/agent-window-usage'
import type { AutomationRunWriter } from './run-writer'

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
  if (!automation || !automationRunTurnEnded(run)) {
    return unavailableAgentUsage(
      collectedAt,
      agentUsageProvider(automation?.agentId),
      'run_not_finished',
      'Usage is only collected for completed automation runs.'
    )
  }
  const { agent, providerSessionId } = resolveRunUsageSource(run, automation)
  if (automation.executionTargetType === 'ssh') {
    return unavailableAgentUsage(
      collectedAt,
      agentUsageProvider(agent),
      'remote_usage_unavailable',
      'Remote automation usage is not available from local usage logs.'
    )
  }
  const needsClaudeTurn =
    agentUsageProvider(agent) === 'claude' &&
    run.sessionKind === 'chat' &&
    (automation.reuseSession || automation.bot?.runsIn === 'chat')
  const usage = await collectAgentWindowUsage(
    agent,
    {
      worktreeId: run.workspaceId,
      terminalSessionId: run.terminalSessionId,
      providerSessionId,
      startedAt: run.startedAt,
      completedAt: collectedAt,
      ...(needsClaudeTurn ? { claudeChatTurn: claudeChatTurn ?? null } : {}),
      chatSessionId: run.sessionKind === 'chat' ? run.chatSessionId : null
    },
    { claudeUsage, codexUsage }
  )
  // A chat run's session is matched only when it began within the run. A terminal run may have been
  // sent to an agent already running there, and a reused chat's Claude turn may continue its
  // session, so the summary infers those from earlier runs.
  return usage.status === 'known' && run.sessionKind === 'chat' && !needsClaudeTurn
    ? { ...usage, continuedSession: false }
    : usage
}

export async function writeAutomationRunUsage(input: {
  store: Store
  runs: AutomationRunWriter
  run: AutomationRun
  claudeChatTurn?: AutomationUsageInput['claudeChatTurn']
  claudeUsage: AutomationUsageClient | null
  codexUsage: AutomationUsageClient | null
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
