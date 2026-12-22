import type { AgentPickerEntry } from '../../../../shared/agent-launch/picker/agent-launch-picker'
import { AgentPickerAcquisition, pending } from './agent-launch-picker-acquisition'
import type {
  AgentPickerAcquisitionObserver as Observer,
  AgentPickerAcquisitionReads as Reads
} from './agent-picker-inventory-source'

export function observeAgentPickerAcquisition(
  key: string,
  entries: AgentPickerEntry[],
  reads: Reads,
  observer: Observer
) {
  let resource = pending.get(key)
  if (!resource) {
    resource = new AgentPickerAcquisition(key, entries, reads)
    pending.set(key, resource)
  }
  return resource.observe(observer)
}

export function retryAgentPickerCatalog(key: string, agent: string, relist = false) {
  pending.get(key)?.retry(agent, relist)
}

export function syncAgentPickerCatalogProfile(key: string, agent: string, profile?: string) {
  pending.get(key)?.setProfile(agent, profile)
}

export function demandAgentPickerModelEfforts(key: string, agent: string, model: string) {
  pending.get(key)?.demandModel(agent, model)
}

export function currentAgentPickerAcquisition(key: string) {
  return pending.get(key)?.currentEntries()
}

export function agentPickerAcquisitionDiagnostics() {
  return [...pending.values()].map((resource) => ({
    key: resource.key,
    observers: resource.observers.size,
    settings: Number(resource.settingsPending),
    ...resource.outstanding
  }))
}
