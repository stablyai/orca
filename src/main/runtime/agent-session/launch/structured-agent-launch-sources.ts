import { BotProviderError } from '../../../../shared/bots/bot-provider-errors'
import type { BotProviderLaunchPlan } from '../../../bots/bot-provider-launch-env'
import type {
  BotProviderSessionResolver,
  SessionRecordForProvider
} from '../../../bots/bot-provider-session-binding'
import { createNativeChatVisualsDelivery } from '../../../native-chat/conversation-files/native-chat-visuals-delivery'
import type { StructuredAgentAdapterContext } from '../installation/structured-agent-runtime-registration-types'
import type { StructuredAgentLaunchSources } from './structured-agent-launch-composition'

/** Shared adapter gate invoked by composeStructuredLaunch so non-Claude adapters cannot bypass provider isolation. */
export async function resolveAndEnforceBotProviderLaunch(
  resolver: BotProviderSessionResolver,
  record: SessionRecordForProvider,
  agent: string
): Promise<BotProviderLaunchPlan | null> {
  const plan = (await resolver(record)) ?? null
  if (plan && plan.context.adapter !== agent) {
    throw new BotProviderError(
      'incompatible_provider_adapter',
      `Session "${record.sessionId}" runs on "${agent}", which is incompatible with provider adapter "${plan.context.adapter}".`,
      {
        providerId: plan.context.resolvedProviderId ?? undefined,
        executionHostId: record.location.executionHostId
      }
    )
  }
  return plan
}

/** The shared launch inputs of the runtime an agent's adapter is built in. */
export function structuredAgentLaunchSources(
  context: Pick<StructuredAgentAdapterContext, 'deps' | 'store' | 'environment'>
): StructuredAgentLaunchSources {
  const { deps } = context
  return {
    store: context.store,
    resolveWorkspacePath: deps.resolveWorkspacePath,
    resolveBaseEnvironment: context.environment.resolveBaseEnvironment,
    resolveAgentEnvironment: context.environment.resolveAgentEnvironment,
    refreshAfterMissingProgram: context.environment.refreshAfterMissingProgram,
    ...(deps.resolveAgentLaunchEnv ? { resolveAgentLaunchEnv: deps.resolveAgentLaunchEnv } : {}),
    ...(deps.resolveSessionEnv ? { resolveSessionEnv: deps.resolveSessionEnv } : {}),
    ...(deps.resolveAgentCommandSettings
      ? { resolveCommandSettings: deps.resolveAgentCommandSettings }
      : {}),
    ...(deps.resolveSessionInstructions
      ? { resolveInstructions: deps.resolveSessionInstructions }
      : {}),
    ...(deps.readOnlySession ? { readOnlySession: deps.readOnlySession } : {}),
    ...(deps.resolveSessionToolServers
      ? { resolveToolServers: deps.resolveSessionToolServers }
      : {}),
    ...(deps.prepareSessionLaunch ? { prepareLaunch: deps.prepareSessionLaunch } : {}),
    ...(deps.resolveSessionLinkedSkills
      ? { resolveLinkedSkills: deps.resolveSessionLinkedSkills }
      : {}),
    ...(deps.resolveSessionOwnSkills ? { resolveOwnSkills: deps.resolveSessionOwnSkills } : {}),
    ...(deps.reportSessionLinkedSkills
      ? { reportLinkedSkills: deps.reportSessionLinkedSkills }
      : {}),
    ...(deps.resolveBotProviderLaunch
      ? { resolveBotProviderLaunch: deps.resolveBotProviderLaunch }
      : {}),
    // Wired by the real hosts only, so a test runtime never loads the bundled skill.
    ...(deps.nativeChatVisuals
      ? {
          prepareVisuals: createNativeChatVisualsDelivery({
            stateDirectory: deps.stateDirectory,
            logger: deps.logger,
            isEnabled: deps.nativeChatVisuals.isEnabled
          })
        }
      : {})
  }
}
