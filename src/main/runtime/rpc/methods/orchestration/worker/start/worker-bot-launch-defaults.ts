import { checkAgentLaunchModelPreferences } from '../../../../../../../shared/agent-launch/choices/agent-launch-model-preferences'
import { isTuiAgent } from '../../../../../../../shared/agent-launch/catalog/tui-agent-config'
import {
  findCatalogModel,
  getAgentSessionOptionLaunchCatalog
} from '../../../../../../../shared/agent-session/options/agent-session-option-catalog'
import { botLaunchSeedOptions } from '../../../../../../../shared/bots/chats/bot-launch'
import { botOfHome } from '../../../../../../bots/bot-home-membership'
import { getStructuredAgentSessionHost } from '../../../../../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import type { OrcaRuntimeService } from '../../../../../orca-runtime'
import {
  sessionCallerOf,
  type OrchestrationEntryCaller
} from '../../../../../orchestration/addressing/orchestration-caller-identity'
import { resolveLauncher } from './worker-retry-launch-defaults'
import type { WorkerStartInput } from './worker-start-input'

/** A fresh worker a bot's chat starts runs on that chat's agent, model and effort, unless the start names its own. */
export function withBotWorkerLaunchDefaults(
  runtime: Pick<OrcaRuntimeService, 'bots' | 'resolveOrchestrationAgentLauncher'>,
  caller: OrchestrationEntryCaller | undefined,
  params: WorkerStartInput
): WorkerStartInput {
  const session = sessionCallerOf(caller)
  const bot = botOfHome(runtime.bots, session)
  if (!session || !bot || params.retryOf || params.terminal) {
    return params
  }
  const record = getStructuredAgentSessionHost()?.deps.store.getRecord(session.sessionId)
  const chat = record
    ? { agent: record.provider, options: record.options }
    : { agent: bot.agent, options: botLaunchSeedOptions(bot.launch) }
  const agent = params.agent ?? chat.agent
  // A paired server resolves its own aliases, so only the agent's id is known to match there.
  const launcher = params.on ? agent : resolveLauncher(runtime, agent)
  if (!isTuiAgent(chat.agent) || launcher !== chat.agent) {
    return params
  }
  const catalog = getAgentSessionOptionLaunchCatalog(chat.agent)
  // A paired server may lack a model added on this host, and would fail only at its first turn.
  const carries = !params.on || (catalog && findCatalogModel(catalog, chat.options?.model ?? ''))
  const { model, effort } = (carries ? chat.options : undefined) ?? {}
  if (!params.model) {
    return {
      ...params,
      agent,
      model,
      effort: params.effort ?? effort,
      // An effort the caller named is refused when it cannot apply, never dropped.
      ...(params.effort ? {} : { inheritedLaunchPreferences: true })
    }
  }
  const keepsEffort =
    !params.effort &&
    params.model === model &&
    !('refusal' in checkAgentLaunchModelPreferences({ agent: chat.agent, model, effort }))
  return { ...params, agent, ...(keepsEffort ? { effort } : {}) }
}
