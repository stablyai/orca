import type { AgentSessionModelCatalogResult } from '#shared/agent-session/agent-session-wire'
import { optionCatalogAgent } from '#shared/agent-session/options/option-catalog-agent'
import type { RuntimeGitContext } from '@/runtime/source-control/git/runtime-git-client-context'
import { rememberAgentPickerAnswer, savedAgentPickerAnswer } from './agent-picker-saved-answers'
import {
  agentPickerListsCliModels,
  readAgentPickerCliModelCatalog
} from './agent-launch-picker-cli-model-catalog'
import { structuredAgentSessionHostSupports } from '@/runtime/native-chat/host-capabilities/structured-agent-session-host-support'
import {
  AGENT_SESSION_MODEL_CATALOG_RELIST_RUNTIME_CAPABILITY,
  AGENT_SESSION_MODEL_EFFORT_DISCOVERY_CAPABILITY
} from '#shared/agent-session/capabilities/structured-agent-session-surface-capabilities'
import { AGENT_LAUNCH_SCOPED_PERMISSIONS_CAPABILITY } from '#shared/agent-launch/contracts/agent-launch-runtime-capability'
import { usesModelSpecificAcpEfforts } from '#shared/agent-session/options/model-catalog/agent-model-catalog-ownership'
import { callStructuredAgentSession } from '@/runtime/native-chat/requests/structured-agent-session-call'
import {
  readModelMenuCatalog,
  type ModelMenuReadScope
} from '@/runtime/native-chat/model-catalogs/model-menu-catalog-read'
import {
  forgetHostModelCatalogSnapshots,
  hostModelCatalogAgentGeneration,
  recordHostModelCatalogSnapshot
} from '@/runtime/native-chat/model-catalogs/host-model-catalog-snapshots'
import { subscribeModelMenuInvalidation } from '@/runtime/native-chat/model-catalogs/model-menu-invalidation'
import { parseStructuredLaunchSeedOptions } from '#shared/native-chat/input/session-options/native-chat-session-option-defaults'
import { isAgentChatPermissionChoice } from '#shared/agent-launch/permissions/agent-chat-permission-mode'
import type { AgentPickerEntry } from '#shared/agent-launch/picker/agent-launch-picker'
import type { RuntimeClientTarget } from '#shared/remote-runtime/host-catalog/runtime-client-target'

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
  const pendingRelist = new Map<string, number>()
  let nextRelistToken = 1
  return {
    catalog: async (
      row: AgentPickerEntry,
      waitForListing: boolean,
      signal: AbortSignal,
      relist = false,
      selectedModel?: string
    ) => {
      // Claude and Agent Teams share one request and one saved list, whichever row is read.
      const entry = { agent: optionCatalogAgent(row.agent) }
      if (cliDiscoveryRuntime && agentPickerListsCliModels(entry)) {
        return readAgentPickerCliModelCatalog(entry.agent, cliDiscoveryRuntime)
      }
      if (!target) {
        return undefined
      }
      const supportsRelist =
        relist &&
        (await structuredAgentSessionHostSupports(
          target,
          AGENT_SESSION_MODEL_CATALOG_RELIST_RUNTIME_CAPABILITY
        ))
      let trackedToken: number | undefined
      if (supportsRelist) {
        trackedToken = nextRelistToken++
        pendingRelist.set(entry.agent, trackedToken)
      } else if (waitForListing) {
        trackedToken = pendingRelist.get(entry.agent)
      }
      const generation = hostModelCatalogAgentGeneration(target, entry.agent)
      let result: AgentSessionModelCatalogResult | undefined
      try {
        result =
          entry.agent === 'antigravity'
            ? await callStructuredAgentSession(target, 'agentSession.modelCatalog', {
                ...(input.worktree ? { worktree: input.worktree } : {}),
                agent: entry.agent,
                ...(waitForListing ? { waitForListing } : {}),
                // The catalog this read answers from, on its host, lists again.
                ...(supportsRelist ? { relist: true } : {})
              })
            : await readModelMenuCatalog(
                {
                  ...input,
                  target,
                  agent: entry.agent,
                  ...(canDiscoverEfforts &&
                  selectedModel &&
                  usesModelSpecificAcpEfforts(entry.agent)
                    ? { selectedModel }
                    : {}),
                  ...(supportsRelist ? { relist: true } : {})
                },
                waitForListing,
                signal
              )
      } catch (error) {
        if (trackedToken !== undefined && pendingRelist.get(entry.agent) === trackedToken) {
          pendingRelist.delete(entry.agent)
        }
        throw error
      }
      if (trackedToken !== undefined && pendingRelist.get(entry.agent) === trackedToken) {
        if (signal.aborted || !result) {
          // The host relist may finish in the background; drop stale snapshots so chats re-read.
          pendingRelist.delete(entry.agent)
          forgetHostModelCatalogSnapshots(target, [entry.agent], { refreshChats: true })
        } else if (!result.listingInProgress && !result.waitExpired) {
          pendingRelist.delete(entry.agent)
          forgetHostModelCatalogSnapshots(target, [entry.agent], { refreshChats: true })
          if (result.origin !== 'unknown') {
            recordHostModelCatalogSnapshot(target, entry.agent, input.worktree ?? null, result)
          }
        }
      }
      // An account change during the read makes this another account's answer.
      if (
        result &&
        !signal.aborted &&
        hostModelCatalogAgentGeneration(target, entry.agent) === generation
      ) {
        rememberAgentPickerAnswer(target, entry.agent, input.worktree, result)
      }
      return result
    },
    /** What the host last answered, for a list that must not empty while it is read again. */
    saved: (row: Pick<AgentPickerEntry, 'agent'>) =>
      target ? savedAgentPickerAnswer(target, row.agent, input.worktree) : undefined,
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
  agent: AgentPickerEntry['agent'],
  launchCwd?: string | null
): Promise<AgentPickerEntry['structured'] | undefined> {
  if (!selector || !target) {
    return undefined
  }
  const trimmedLaunchCwd = launchCwd?.trim() || undefined
  const supportsLaunchCwd =
    trimmedLaunchCwd !== undefined &&
    (await structuredAgentSessionHostSupports(target, AGENT_LAUNCH_SCOPED_PERMISSIONS_CAPABILITY))
  const support = await callStructuredAgentSession(target, 'agentSession.createSupport', {
    worktree: selector,
    agent,
    ...(supportsLaunchCwd ? { launchCwd: trimmedLaunchCwd } : {})
  })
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
