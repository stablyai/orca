import { normalizeCustomAcpAgents, type CustomAcpAgentConfig } from '#shared/acp/custom-acp-agents'
import { syncCustomAcpAgentLabels } from '#shared/agent-status/presentation/custom-agent-label-registry'
import type { GlobalSettings } from '#shared/settings/global-settings-types'
import { registerAcpRelayAgent } from '../process/acp-relay-work-markers'
import type { AcpLaunchSpec } from './acp-launch-contract'
import { buildCustomAcpLaunchSpec } from './custom-acp-launch-spec'

export type CustomAcpRegistryEntry = {
  config: CustomAcpAgentConfig
  spec: AcpLaunchSpec
  signature: string
  launchSignature: string
}

function customAcpLaunchSignature(config: CustomAcpAgentConfig): string {
  return JSON.stringify({
    id: config.id,
    command: config.command,
    args: config.args,
    env: config.env ?? null,
    fullAccessArgs: config.fullAccessArgs ?? null,
    permissionModes: config.permissionModes ?? null,
    loginCommand: config.loginCommand ?? null
  })
}

let entries: readonly CustomAcpRegistryEntry[] = []
let entriesByAgent = new Map<string, CustomAcpRegistryEntry>()
let lastSignature = '[]'
const listeners = new Set<() => void>()

export function customAcpRegistryEntries(): readonly CustomAcpRegistryEntry[] {
  return entries
}

export function customAcpLaunchSpecs(): readonly AcpLaunchSpec[] {
  return entries.map((entry) => entry.spec)
}

export function customAcpLaunchSpecFor(agent: string): AcpLaunchSpec | null {
  return entriesByAgent.get(agent)?.spec ?? null
}

export function customAcpAgentConfigFor(agent: string): CustomAcpAgentConfig | null {
  return entriesByAgent.get(agent)?.config ?? null
}

export function syncCustomAcpAgents(
  rawConfigs: readonly CustomAcpAgentConfig[] | undefined
): boolean {
  const normalized = normalizeCustomAcpAgents(rawConfigs ?? [])
  const nextSignature = JSON.stringify(normalized)
  if (nextSignature === lastSignature) {
    return false
  }
  const nextEntries: CustomAcpRegistryEntry[] = normalized.map((config) => {
    const signature = JSON.stringify(config)
    const existing = entriesByAgent.get(config.id)
    if (existing && existing.signature === signature) {
      return existing
    }
    const spec = buildCustomAcpLaunchSpec(config)
    registerAcpRelayAgent(spec)
    return { config, spec, signature, launchSignature: customAcpLaunchSignature(config) }
  })
  entries = nextEntries
  entriesByAgent = new Map(nextEntries.map((entry) => [entry.config.id, entry]))
  lastSignature = nextSignature
  syncCustomAcpAgentLabels(normalized)
  for (const listener of listeners) {
    listener()
  }
  return true
}

export function onCustomAcpAgentsChanged(listener: () => void): () => void {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

export function bindCustomAcpAgentsStore(
  store: {
    getSettings(): Pick<GlobalSettings, 'customAcpAgents'>
    onSettingsChanged?(
      listener: (updates: Partial<GlobalSettings>, settings: GlobalSettings) => void
    ): () => void
  } | null
): () => void {
  if (!store) {
    return () => {}
  }
  syncCustomAcpAgents(store.getSettings().customAcpAgents)
  return (
    store.onSettingsChanged?.((updates, settings) => {
      if ('customAcpAgents' in updates) {
        syncCustomAcpAgents(settings.customAcpAgents)
      }
    }) ?? (() => {})
  )
}
