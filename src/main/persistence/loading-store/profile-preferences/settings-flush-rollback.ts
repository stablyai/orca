import type { StoreRuntimeState } from '../store-runtime-state'
import type { GlobalSettings } from '../../../../shared/settings/global-settings-types'
import { chatHistoryDeletionUpdates } from '../../../../shared/settings/workspace-chat-history-settings'
import { retireAtRestCommandSettings } from '../../../native-chat/agent-session-wire/options/at-rest-command-context'
import { createAgentModelCatalogSettingsExpiry } from '../../../native-chat/agent-model-catalog/agent-model-catalog-account-expiry'
import { agentModelCatalogStore } from '../../../native-chat/agent-model-catalog/agent-model-catalog-store'

const trackedSwitches = [
  'experimentalAppRail',
  'experimentalActivityCenter',
  'appRailAutoHide',
  'showTasksButton',
  'showAutomationsButton',
  'showMobileButton',
  'showPluginsButton',
  'showSkillsButton',
  'showArtifactsButton',
  'deleteOrcaChatsWithWorkspace',
  'deleteAgentTranscriptsWithWorkspace'
] as const satisfies readonly (keyof GlobalSettings)[]
export type SwitchWrites = Partial<Record<(typeof trackedSwitches)[number], number>>

// A later explicit choice can match the pending value and still need to survive rollback.
export function recordSwitchWrites(writes: SwitchWrites, updates: Partial<GlobalSettings>): void {
  for (const key of trackedSwitches) {
    const legacyHistoryWrite =
      (key === 'deleteOrcaChatsWithWorkspace' || key === 'deleteAgentTranscriptsWithWorkspace') &&
      'deleteChatHistoryWithWorkspace' in updates
    if (key in updates || legacyHistoryWrite) {
      writes[key] = (writes[key] ?? 0) + 1
    }
  }
}

export const shouldRollbackSettingsOnIndeterminate = (
  updates: Partial<GlobalSettings>,
  enablingRail: boolean
): boolean => enablingRail || 'agentCliUpdateMode' in updates || 'agentHookAdmission' in updates

/** Restores the keys a failed flush wrote unless a later write already replaced them. */
export function createSettingsFlushRollback(
  runtime: Pick<StoreRuntimeState, 'state' | 'settingsChangeListeners'>,
  switchWrites: SwitchWrites,
  previous: GlobalSettings,
  next: GlobalSettings,
  updates: Partial<GlobalSettings>
): () => void {
  const previousEntries = new Map(Object.entries(previous))
  const updateKeys = new Set(Object.keys(updates))
  const chatHistoryKeys = Object.keys(chatHistoryDeletionUpdates(previous, updates))
  const written = { ...switchWrites }
  return () => {
    const rollbackKeys = new Set([...updateKeys, ...chatHistoryKeys])
    for (const key of trackedSwitches) {
      if (switchWrites[key] !== written[key]) {
        rollbackKeys.delete(key)
      }
    }
    const currentEntries = new Map(Object.entries(runtime.state.settings))
    const nextEntries = new Map(Object.entries(next))
    const restoredUpdates: Record<string, unknown> = Object.fromEntries(
      Object.entries(previous).filter(
        ([key]) => rollbackKeys.has(key) && Object.is(currentEntries.get(key), nextEntries.get(key))
      )
    )
    const restoredSettings = { ...runtime.state.settings, ...restoredUpdates }
    for (const key of rollbackKeys) {
      if (!previousEntries.has(key) && Object.is(currentEntries.get(key), nextEntries.get(key))) {
        Reflect.deleteProperty(restoredSettings, key)
        restoredUpdates[key] = undefined
      }
    }
    if (rollbackKeys.has('experimentalAppRail') && !restoredSettings.experimentalAppRail) {
      restoredSettings.experimentalActivityCenter = false
    }
    if (chatHistoryKeys.length > 0) {
      // A concurrent settings write can change either part during the disk wait.
      restoredSettings.deleteChatHistoryWithWorkspace = chatHistoryDeletionUpdates(
        restoredSettings,
        { deleteOrcaChatsWithWorkspace: restoredSettings.deleteOrcaChatsWithWorkspace }
      ).deleteChatHistoryWithWorkspace
    }
    if (
      !('computerAwakeMode' in restoredUpdates) &&
      'keepComputerAwakeWhileAgentsRun' in restoredUpdates &&
      restoredSettings.computerAwakeMode !== undefined
    ) {
      restoredSettings.keepComputerAwakeWhileAgentsRun =
        restoredSettings.computerAwakeMode !== 'off'
    }
    createAgentModelCatalogSettingsExpiry(agentModelCatalogStore, runtime.state.settings)(
      restoredUpdates,
      restoredSettings
    )
    runtime.state.settings = restoredSettings
    retireAtRestCommandSettings(updateKeys)
    // Close grants opened against a tentative device audience.
    const audience = Object.fromEntries(
      Object.entries(restoredUpdates).filter(([key]) =>
        ['androidProjectDevices', 'autoShareProjectEmulators', 'mobileEmulatorEnabled'].includes(
          key
        )
      )
    )
    if (Object.keys(audience).length) {
      for (const listener of runtime.settingsChangeListeners) {
        try {
          listener(audience, restoredSettings, undefined)
        } catch (error) {
          console.error('[preferences] Device audience rollback listener failed:', error)
        }
      }
    }
  }
}
