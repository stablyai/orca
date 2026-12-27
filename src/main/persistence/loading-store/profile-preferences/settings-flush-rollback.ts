import { isTuiAgent } from '#shared/agent-launch/catalog/tui-agent-config'
import { writesPermissions } from './worker-permission-commit-state'
import { legacyChatPermissionWrite } from '../../applying-settings/legacy-chat-permission-write'
import type { GlobalSettings } from '#shared/settings/global-settings-types'
import { chatHistoryDeletionUpdates } from '#shared/settings/workspace-chat-history-settings'
import { retireAtRestCommandSettings } from '../../../native-chat/agent-session-wire/options/at-rest-command-context'
import { createAgentModelCatalogSettingsExpiry } from '../../../native-chat/agent-model-catalog/agent-model-catalog-account-expiry'
import { agentModelCatalogStore } from '../../../native-chat/agent-model-catalog/agent-model-catalog-store'

const trackedSwitches = [
  'agentPermissionDefault',
  'nativeChatPermissionMode',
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
export type SwitchWrites = Record<string, number>
const permissionMaps = ['agentPermissionOverrides', 'agentWorkerHonorAgentPermission'] as const

function writtenPermissionAgents(
  field: (typeof permissionMaps)[number],
  updates: Partial<GlobalSettings>,
  before: GlobalSettings,
  next: GlobalSettings
) {
  return field === 'agentWorkerHonorAgentPermission'
    ? Object.keys(updates[field] ?? {})
    : new Set([...Object.keys(before[field] ?? {}), ...Object.keys(next[field] ?? {})])
}

export function withPermissionWrites(current: GlobalSettings, updates: Partial<GlobalSettings>) {
  return 'nativeChatPermissionMode' in updates || 'agentPermissionDefault' in updates
    ? { ...updates, ...legacyChatPermissionWrite(current, updates) }
    : updates
}

// A later explicit choice can match the pending value and still need to survive rollback.
export function recordSwitchWrites(
  writes: SwitchWrites,
  updates: Partial<GlobalSettings>,
  before: GlobalSettings,
  next: GlobalSettings
): void {
  for (const field of permissionMaps) {
    if (!(field in updates)) {
      continue
    }
    for (const agent of writtenPermissionAgents(field, updates, before, next)) {
      if (
        !isTuiAgent(agent) ||
        (field === 'agentPermissionOverrides' && before[field]?.[agent] === next[field]?.[agent])
      ) {
        continue
      }
      const key = `${field}.${agent}`
      writes[key] = (writes[key] ?? 0) + 1
    }
  }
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
): boolean =>
  writesPermissions(updates) ||
  enablingRail ||
  'agentCliUpdateMode' in updates ||
  'agentHookAdmission' in updates

/** Restores the keys a failed flush wrote unless a later write already replaced them. */
export function createSettingsFlushRollback(
  runtime: { state: { settings: GlobalSettings } },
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
    for (const field of permissionMaps) {
      rollbackKeys.delete(field)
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
    for (const field of permissionMaps) {
      if (!updateKeys.has(field)) {
        continue
      }
      const restored: Record<string, unknown> = { ...restoredSettings[field] }
      for (const agent of writtenPermissionAgents(field, updates, previous, next)) {
        const key = `${field}.${agent}`
        if (
          !isTuiAgent(agent) ||
          written[key] !== switchWrites[key] ||
          restored[agent] !== next[field]?.[agent]
        ) {
          continue
        }
        const value = previous[field]?.[agent]
        if (value === undefined) {
          delete restored[agent]
        } else {
          Object.assign(restored, { [agent]: value })
        }
      }
      Object.assign(restoredSettings, { [field]: restored })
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
  }
}
