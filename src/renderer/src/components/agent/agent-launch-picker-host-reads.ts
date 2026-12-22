import type { AgentSessionModelCatalogResult } from '../../../../shared/agent-session/agent-session-wire'
import type { RuntimeGitContext } from '@/runtime/source-control/git/runtime-git-client-context'
import {
  agentPickerListsCliModels,
  readAgentPickerCliModelCatalog
} from './agent-launch-picker-cli-model-catalog'
import { structuredAgentSessionHostSupports } from '@/runtime/native-chat/host-capabilities/structured-agent-session-host-support'
import {
  AGENT_SESSION_MODEL_CATALOG_PROFILE_RUNTIME_CAPABILITY,
  AGENT_SESSION_MODEL_CATALOG_RELIST_RUNTIME_CAPABILITY,
  AGENT_SESSION_MODEL_EFFORT_DISCOVERY_CAPABILITY
} from '../../../../shared/agent-session/capabilities/structured-agent-session-surface-capabilities'
import { agentProfileChangesModelCatalog } from '../../../../shared/agent-launch/profiles/agent-profiles'
import { usesModelSpecificAcpEfforts } from '../../../../shared/agent-session/options/model-catalog/agent-model-catalog-ownership'
import { callStructuredAgentSession } from '@/runtime/native-chat/requests/structured-agent-session-call'
import {
  readModelMenuCatalog,
  type ModelMenuReadScope
} from '@/runtime/native-chat/model-catalogs/model-menu-catalog-read'
import { subscribeModelMenuInvalidation } from '@/runtime/native-chat/model-catalogs/model-menu-invalidation'
import { parseStructuredLaunchSeedOptions } from '../../../../shared/native-chat/input/session-options/native-chat-session-option-defaults'
import { isAgentChatPermissionChoice } from '../../../../shared/agent-launch/permissions/agent-chat-permission-mode'
import type { AgentPickerEntry } from '../../../../shared/agent-launch/picker/agent-launch-picker'
import type { StructuredAgentCreateSupportReply } from '../../../../shared/agent-session/lifecycle/operations/structured-agent-create-support-reply'
import type { RuntimeClientTarget } from '../../../../shared/remote-runtime/host-catalog/runtime-client-target'

export function agentPickerModelCatalogReads(
  input: Omit<ModelMenuReadScope, 'agent' | 'target' | 'selectedModel'> & {
    target: RuntimeClientTarget | null
    cliDiscoveryRuntime?: RuntimeGitContext | null
    hostCapabilities?: readonly string[] | null
  }
) {
  const { target, cliDiscoveryRuntime } = input
  const canDiscoverEfforts =
    input.hostCapabilities?.includes(AGENT_SESSION_MODEL_EFFORT_DISCOVERY_CAPABILITY) === true
  return {
    catalog: async (
      entry: AgentPickerEntry,
      waitForListing: boolean,
      signal: AbortSignal,
      relist = false,
      selectedModel?: string,
      profile?: string
    ) =>
      cliDiscoveryRuntime && agentPickerListsCliModels(entry)
        ? readAgentPickerCliModelCatalog(entry.agent, cliDiscoveryRuntime)
        : !target
          ? undefined
          : entry.agent === 'antigravity'
            ? callStructuredAgentSession<AgentSessionModelCatalogResult>(
                target,
                'agentSession.modelCatalog',
                {
                  ...(input.worktree ? { worktree: input.worktree } : {}),
                  agent: entry.agent,
                  ...(waitForListing ? { waitForListing } : {}),
                  // The catalog this read answers from, on its host, lists again.
                  ...(relist &&
                  (await structuredAgentSessionHostSupports(
                    target,
                    AGENT_SESSION_MODEL_CATALOG_RELIST_RUNTIME_CAPABILITY
                  ))
                    ? { relist: true }
                    : {})
                }
              )
            : readModelMenuCatalog(
                {
                  ...input,
                  target,
                  agent: entry.agent,
                  ...(entry.catalogSessionId ? { sessionId: entry.catalogSessionId } : {}),
                  ...(profile &&
                  agentProfileChangesModelCatalog(entry.agent) &&
                  (await structuredAgentSessionHostSupports(
                    target,
                    AGENT_SESSION_MODEL_CATALOG_PROFILE_RUNTIME_CAPABILITY
                  ))
                    ? { profile }
                    : {}),
                  ...(canDiscoverEfforts &&
                  selectedModel &&
                  usesModelSpecificAcpEfforts(entry.agent)
                    ? { selectedModel }
                    : {}),
                  ...(relist &&
                  (await structuredAgentSessionHostSupports(
                    target,
                    AGENT_SESSION_MODEL_CATALOG_RELIST_RUNTIME_CAPABILITY
                  ))
                    ? { relist: true }
                    : {})
                },
                waitForListing,
                signal
              ),
    canDiscoverEfforts,
    refreshOnInvalidation: (entry: Pick<AgentPickerEntry, 'agent'>) =>
      !!target &&
      !(cliDiscoveryRuntime && agentPickerListsCliModels(entry)) &&
      entry.agent !== 'antigravity',
    subscribeInvalidation: target
      ? (listener: () => void) => subscribeModelMenuInvalidation(target, listener)
      : undefined
  }
}

export async function readAgentPickerLaunchSupport(
  target: RuntimeClientTarget | null,
  selector: string | undefined,
  agent: AgentPickerEntry['agent']
): Promise<AgentPickerEntry['structured'] | undefined> {
  if (!selector || !target) {
    return undefined
  }
  const support = await callStructuredAgentSession<
    StructuredAgentCreateSupportReply & { seedOptions?: unknown }
  >(target, 'agentSession.createSupport', { worktree: selector, agent })
  if (!support.supported) {
    return undefined
  }
  const { model, permissionMode, ...options } =
    parseStructuredLaunchSeedOptions(support.seedOptions) ?? {}
  return {
    ...(model ? { model } : {}),
    options,
    ...(isAgentChatPermissionChoice(permissionMode) ? { permissionMode } : {})
  }
}
