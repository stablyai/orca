import * as z from 'zod'
import type { TuiAgent } from '../../../../src/shared/agent-launch/catalog/tui-agent'
import { isTuiAgent } from '../../../../src/shared/agent-launch/catalog/tui-agent-config'
import { optionCatalogAgent } from '../../../../src/shared/agent-session/options/option-catalog-agent'
import {
  AgentPinnedModelsSchema,
  type AgentPinnedModels
} from '../../../../src/shared/settings/agent-pinned-models'
import { salvagedOptional } from '../../../../src/shared/validation/zod-salvage'
import { bindDeferredRpcOperation, defineRpcOperation } from '../../transport/rpc/rpc-operation'
import type { RpcCompatibleReader } from '../../transport/rpc/rpc-operation-contract'
import { rpcResultVariant } from '../../transport/rpc/rpc-operation-result-reader'
import type { RpcClient } from '../../transport/rpc/rpc-client-contract'
import { isMobileMethodUnavailableError } from '../../transport/rpc/mobile-method-unavailable'
import { connectionHostSettingsRead } from '../../query/host-settings-query'
import { settingsField, settingsMember } from '../../settings/mobile-settings-projection'

// New-tab checks the sibling's refusal before touching settings, but after its own refusal.
const newTabSettingsReader: RpcCompatibleReader<
  unknown,
  'deferred-settings-member',
  () => unknown
> = (raw) => ({
  compatible: true,
  variant: 'deferred-settings-member',
  value: () => settingsMember(raw),
  salvage: { droppedPaths: [], droppedCount: 0 }
})

const rawNewTabSettingsRead = bindDeferredRpcOperation(
  defineRpcOperation({
    name: 'settings.new-tab-message-error',
    method: 'settings.get',
    acceptance: 'require-result-or-throw-message',
    barrier: 'after-caller-barrier',
    read: newTabSettingsReader
  })
)
export const newTabSettingsRead = connectionHostSettingsRead(rawNewTabSettingsRead, 'in-flight')

export const agentLaunchPolicyRead = bindDeferredRpcOperation(
  defineRpcOperation({
    name: 'settings.mobile-automation-agent-policy',
    method: 'settings.getAgentLaunch',
    acceptance: 'require-result-or-throw',
    barrier: 'after-caller-barrier',
    read: rpcResultVariant(
      'agent-policy',
      z.object({
        settings: z.object({
          // A newer host's default agent reads as unset, so agent discovery still loads.
          defaultTuiAgent: salvagedOptional(
            'defaultTuiAgent',
            z
              .custom<TuiAgent | 'blank'>((value) => isTuiAgent(value) || value === 'blank')
              .nullable()
          ),
          disabledTuiAgents: z.array(z.string()).optional(),
          agentPinnedModels: salvagedOptional('agentPinnedModels', AgentPinnedModelsSchema)
        })
      })
    )
  })
)

type AgentLaunchPolicy = {
  defaultTuiAgent?: TuiAgent | 'blank' | null
  disabledTuiAgents?: string[]
  agentPinnedModels?: AgentPinnedModels
}

/**
 * The paired desktop answers settings.get even in a server workspace it relays, so read the
 * server's own default, hidden agents and pinned models there, as desktop does. Deferred like the
 * settings read.
 */
export async function requestServerAgentPolicy(
  client: RpcClient
): Promise<() => AgentLaunchPolicy | null> {
  if (!client.requestRoute?.(undefined).intermediary) {
    return () => null
  }
  const reply = await agentLaunchPolicyRead.request(client)
  // A server older than the method keeps the desktop's agent order, never the desktop's pins.
  if (!reply.ok && isMobileMethodUnavailableError(reply.error.code, reply.error.message)) {
    return () => ({ agentPinnedModels: {} })
  }
  return () => {
    const policy = agentLaunchPolicyRead.interpret(reply).settings
    return {
      defaultTuiAgent: policy.defaultTuiAgent ?? null,
      disabledTuiAgents: policy.disabledTuiAgents ?? [],
      agentPinnedModels: policy.agentPinnedModels ?? {}
    }
  }
}

export function withServerAgentPolicy(
  settings: unknown,
  policy: AgentLaunchPolicy | null
): unknown {
  if (!policy || typeof settings !== 'object' || settings === null) {
    return settings
  }
  return { ...settings, ...policy }
}

/** Undefined on hosts older than the setting and while the agent has no pins. */
export function pinnedModelsOf(settings: unknown, agent: string): string[] | undefined {
  const pins = AgentPinnedModelsSchema.safeParse(settingsField(settings, 'agentPinnedModels'))
  return pins.success ? pins.data[optionCatalogAgent(agent)] : undefined
}
