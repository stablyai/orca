import { agentCopyForAgent } from '#shared/agent-launch/catalog/agent-copy-id'
import { checkAgentLaunchModelPreferences } from '#shared/agent-launch/choices/agent-launch-model-preferences'
import type { TuiAgent } from '#shared/agent-launch/catalog/tui-agent'
import { isTuiAgent } from '#shared/agent-launch/catalog/tui-agent-config'
import { botLaunchSeedOptions } from '#shared/bots/chats/bot-launch'
import { botOfHome } from '../../../../../../bots/workspaces/bot-home-membership'
import { getStructuredAgentSessionHost } from '../../../../../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import type { OrcaRuntimeService } from '../../../../../orca-runtime'
import type { AgentWorkersPart } from '../../../../../orchestration/workers/agent-workers-part'
import {
  sessionCallerOf,
  type OrchestrationEntryCaller
} from '../../../../../orchestration/addressing/orchestration-caller-identity'
import {
  agentCommandOverrideRefusal,
  createWorkerLaunchReceipt,
  resolveWorkerLaunchPreferences,
  type ResolvedWorkerLaunch
} from './launch/worker-launch-preferences'
import { resolveLauncher } from './worker-retry-launch-defaults'
import type { WorkerStartInput } from './worker-start-input'

/** Another host's agent may not take the chat's model or effort, and would fail only at its first turn. */
export async function withoutBotLaunchChoicesOffHost(args: {
  workers: Pick<AgentWorkersPart, 'startsOrchestrationAgentOnNativeHost'>
  params: Pick<WorkerStartInput, 'modelFromBotChat' | 'effortFromBotChat'>
  agent: TuiAgent | undefined
  launch: ResolvedWorkerLaunch
  target: { repo?: string; worktree?: string }
}): Promise<ResolvedWorkerLaunch> {
  const { workers, params, agent, launch, target } = args
  const { modelFromBotChat, effortFromBotChat } = params
  if (
    (!modelFromBotChat && !effortFromBotChat) ||
    !agent ||
    !launch.preferences ||
    launch.terminalRefusal
  ) {
    return launch
  }
  try {
    if (await workers.startsOrchestrationAgentOnNativeHost(agent, target)) {
      return launch
    }
  } catch {
    // The terminal's own launch reports a host that cannot be resolved.
  }
  const { model, effort, agentCopy } = launch.preferences
  // Refuse an explicit effort without a model. The copy still owns the terminal command.
  const settled = modelFromBotChat
    ? resolveWorkerLaunchPreferences({ agent, effort: effortFromBotChat ? undefined : effort })
    : { preferences: { model }, receipt: createWorkerLaunchReceipt({ agent, model }) }
  return agentCopy ? { ...settled, preferences: { ...settled.preferences, agentCopy } } : settled
}

/** A fresh worker a bot's chat starts runs on that chat's agent, model and effort, unless the start names its own. */
export function withBotWorkerLaunchDefaults(
  { parts }: OrcaRuntimeService,
  caller: OrchestrationEntryCaller | undefined,
  params: WorkerStartInput
): WorkerStartInput {
  const session = sessionCallerOf(caller)
  const bot = botOfHome(parts.bots.records, session)
  if (!session || !bot || params.retryOf || params.terminal) {
    return params
  }
  const record = getStructuredAgentSessionHost()?.deps.store.getRecord(session.sessionId)
  const chat = record
    ? { agent: record.provider, options: record.options }
    : { agent: bot.agent, options: botLaunchSeedOptions(bot.launch) }
  const copy = agentCopyForAgent((record ?? bot).agentCopy ?? undefined, chat.agent)
  const agent = params.agent ?? copy ?? chat.agent
  if (copy && agent !== copy) {
    return params
  }
  // A paired server resolves its own aliases, so only the agent's id is known to match there.
  const launcher =
    agent === copy ? chat.agent : params.on ? agent : resolveLauncher(parts.workers, agent)
  if (!isTuiAgent(chat.agent) || launcher !== chat.agent) {
    return params
  }
  // A paired server may run its own command for this agent, which a model sent from here would conflict with.
  if (params.on) {
    return { ...params, agent }
  }
  const { model, effort } = chat.options ?? {}
  if (!params.model) {
    return {
      ...params,
      agent,
      model,
      effort: params.effort ?? effort,
      ...(model ? { modelFromBotChat: true } : {}),
      ...(effort && !params.effort ? { effortFromBotChat: true } : {}),
      // An effort the caller named is refused when it cannot apply, never dropped.
      ...(params.effort ? {} : { inheritedLaunchPreferences: true })
    }
  }
  // Nothing drops an effort the start cannot take once the caller named the model.
  const keepsEffort =
    effort &&
    !params.effort &&
    params.model === model &&
    !(
      'refusal' in
      checkAgentLaunchModelPreferences({
        agent: chat.agent,
        model,
        effort,
        // The start checks this itself, for the model the caller named.
        openCodeModelLaunchSupported: true
      })
    ) &&
    !agentCommandOverrideRefusal(parts.host, chat.agent, {
      model,
      effort,
      agentCopy: copy
    })
  return { ...params, agent, ...(keepsEffort ? { effort, effortFromBotChat: true } : {}) }
}
