import {
  agentPickerChoiceSeeds,
  type AgentPickerDefaultSettings
} from '../../../../shared/agent-launch/picker/agent-launch-picker-defaults'
import {
  agentPickerEntriesFromRows,
  type AgentPickerEntry
} from '../../../../shared/agent-launch/picker/agent-launch-picker'
import { getAgentSessionOptionLaunchCatalog } from '../../../../shared/agent-session/options/agent-session-option-catalog'
import { getAgentLabel } from '@/lib/agent-catalog/agent-catalog'
import { agentPickerListsCliModels } from './agent-launch-picker-cli-model-catalog'
import type { NewTabAgentMenuModel } from './launch-menu/new-tab-agent-menu-model'

export function buildAgentPickerInventoryEntries(args: {
  model: NewTabAgentMenuModel
  defaults: AgentPickerDefaultSettings | null | undefined
  registeredAgents: readonly { agent: string }[] | undefined
  hasTarget: boolean
  cliDiscoveryRuntime: boolean
  coherentCatalog: boolean
  seedSource: 'configured' | 'chat'
  catalogSession?: { agent: string; sessionId: string }
}): AgentPickerEntry[] {
  if (args.model.state !== 'settled') {
    return []
  }
  return agentPickerEntriesFromRows(
    args.model.rows,
    args.model.detection.detectedIds ?? [],
    (agent) => agentPickerChoiceSeeds(agent, args.defaults, args.seedSource),
    getAgentLabel,
    args.model.defaultTuiAgent,
    args.catalogSession
  ).map((entry) => ({
    ...entry,
    coherentCatalog: args.coherentCatalog,
    ...((!args.hasTarget && !(args.cliDiscoveryRuntime && agentPickerListsCliModels(entry))) ||
    !entry.surfaces.length ||
    (args.registeredAgents &&
      !args.registeredAgents.some(({ agent }) => agent === entry.agent) &&
      !getAgentSessionOptionLaunchCatalog(entry.agent))
      ? { catalogRead: 'unsupported' as const }
      : {})
  }))
}
