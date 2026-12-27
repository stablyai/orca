import { isTuiAgent } from '#shared/agent-launch/catalog/tui-agent-config'
import type { TuiAgent } from '#shared/agent-launch/catalog/tui-agent'
import type { GlobalSettings } from '#shared/settings/global-settings-types'

export type RemoteTextActionHostAgents = {
  defaultTuiAgent: TuiAgent | 'blank' | null
  disabledTuiAgents: TuiAgent[]
}

type HostAgentSettings = Partial<Pick<GlobalSettings, 'defaultTuiAgent' | 'disabledTuiAgents'>>

/** Reads the selected host's agent defaults; undefined when an older host reports neither. */
export function readRemoteTextActionHostAgents(
  settings: HostAgentSettings
): RemoteTextActionHostAgents | undefined {
  if (settings.defaultTuiAgent === undefined && settings.disabledTuiAgents === undefined) {
    return undefined
  }
  const rawDefault = settings.defaultTuiAgent
  return {
    defaultTuiAgent:
      rawDefault === 'blank' || (typeof rawDefault === 'string' && isTuiAgent(rawDefault))
        ? rawDefault
        : null,
    disabledTuiAgents: Array.isArray(settings.disabledTuiAgents)
      ? settings.disabledTuiAgents.filter((value): value is TuiAgent => isTuiAgent(value))
      : []
  }
}

/** Only a selected host with reported defaults replaces this computer's fallback props. */
export function remoteTextActionHostAgentProps(
  remoteEnvironmentId: string | undefined,
  agents: RemoteTextActionHostAgents | undefined
): {
  hostDefaultTuiAgent?: TuiAgent | 'blank' | null
  hostDisabledTuiAgents?: TuiAgent[]
} {
  return remoteEnvironmentId && agents
    ? {
        hostDefaultTuiAgent: agents.defaultTuiAgent,
        hostDisabledTuiAgents: agents.disabledTuiAgents
      }
    : {}
}
