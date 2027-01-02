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
  chatCreatedAt,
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
  turnEndedAt,
  claudeUsage,
  codexUsage
}: {
  automation: Automation | undefined
  run: AutomationRun
  claudeChatTurn?: AutomationUsageInput['claudeChatTurn']
  turnEndedAt: number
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
  const provider = agentUsageProvider(agent)
  if (automation.executionTargetType === 'ssh') {
    return unavailableAgentUsage(
      collectedAt,
      provider,
      'remote_usage_unavailable',
      'Remote automation usage is not available from local usage logs.'
    )
  }
  const chatSessionId = run.sessionKind === 'chat' ? run.chatSessionId : null
  const chatCreated = chatCreatedAt(chatSessionId)
  const sharedChat = chatCreated !== null && chatCreated < run.createdAt
  // A bot's run in a chat that had turns before it is counted as that chat's turn, with the bot; only
  // a run whose own Claude turn is known shows its tokens too, and the bot's rates leave it out.
  if (sharedChat && automation.bot && !(provider === 'claude' && claudeChatTurn)) {
    return unavailableAgentUsage(
      collectedAt,
      provider,
      'ambiguous_session',
      "This run went to a bot chat that had turns before it, so its tokens count with the bot's."
    )
  }
  // Grok and agy are read over a time window of the chat; in a chat that had turns before the run,
  // a turn queued ahead of the run's would fall inside it.
  if (sharedChat && (provider === 'grok' || provider === 'antigravity')) {
    return unavailableAgentUsage(
      collectedAt,
      provider,
      'ambiguous_session',
      "This run shared its chat with earlier turns, so its own tokens can't be told apart."
    )
  }
  const needsClaudeTurn =
    provider === 'claude' &&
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
      ...(needsClaudeTurn && claudeChatTurn ? { turnStartedAt: claudeChatTurn.startedAt } : {}),
      chatSessionId,
      turnEndedAt
    },
    { claudeUsage, codexUsage }
  )
  // A chat made for the run gave it a provider session of its own. A reused chat continued its
  // session (Claude and Codex live meters measure it), and a terminal run may have been sent to an
  // agent already running there, so the summary infers those from earlier runs.
  if (usage.status !== 'known' || run.sessionKind !== 'chat') {
    return usage
  }
  return sharedChat ? { ...usage, continuedSession: true } : { ...usage, continuedSession: false }
}

export async function writeAutomationRunUsage(input: {
  store: Store
  runs: AutomationRunWriter
  run: AutomationRun
  claudeChatTurn?: AutomationUsageInput['claudeChatTurn']
  turnEndedAt: number
  claudeUsage: AutomationUsageClient | null
  codexUsage: AutomationUsageClient | null
}): Promise<AutomationRun> {
  const { store, run } = input
  const usage = await collectAutomationRunUsage({
    automation: store.listAutomations().find((entry) => entry.id === run.automationId),
    run,
    claudeChatTurn: input.claudeChatTurn,
    turnEndedAt: input.turnEndedAt,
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
