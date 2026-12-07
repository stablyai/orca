import type { GlobalSettings } from '../../shared/settings/global-settings-types'
import { applyCustomAcpAgentName } from '../../shared/agent-launch/catalog/custom-acp-agent-name'
import type { Implementation } from '../acp/generated/acp-protocol.generated'

type NameSettingsStore = {
  getSettings(): GlobalSettings
  updateSettings(updates: Partial<GlobalSettings>, options?: { notifyListeners?: boolean }): unknown
  onSettingsChanged(
    listener: (updates: Partial<GlobalSettings>, settings: GlobalSettings) => void
  ): () => void
}

let recordReportedName: ((name: string) => void) | null = null

/** Keeps this process's Custom ACP agent name current and saves the name the agent reports. */
export function installCustomAcpAgentNameSync(store: NameSettingsStore): () => void {
  applyCustomAcpAgentName(store.getSettings())
  recordReportedName = (name) => {
    if (store.getSettings().customAcpAgentReportedName !== name) {
      store.updateSettings({ customAcpAgentReportedName: name }, { notifyListeners: true })
    }
  }
  const stop = store.onSettingsChanged((updates, settings) => {
    if ('customAcpAgentName' in updates || 'customAcpAgentReportedName' in updates) {
      applyCustomAcpAgentName(settings)
    }
  })
  return () => {
    recordReportedName = null
    stop()
  }
}

/** Records the name a Custom ACP agent's `initialize` reply gives (`agentInfo`). */
export function noteCustomAcpAgentInfo(
  agent: string,
  info: Implementation | null | undefined
): void {
  const name = info?.title?.trim() || info?.name?.trim()
  if (agent === 'custom-acp' && name) {
    recordReportedName?.(name)
  }
}
