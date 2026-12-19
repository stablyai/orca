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

const CONSENT_SETTINGS_KEYS = ['agentHookAdmission', 'agentHookPrompt', 'agentHookConsent'] as const

export type PendingConsentMask = {
  previous: GlobalSettings
  next: GlobalSettings
  keys: readonly (typeof CONSENT_SETTINGS_KEYS)[number][]
}

export function shouldRollbackSettingsOnIndeterminate(
  updates: Partial<GlobalSettings>,
  enablingRail: boolean
): boolean {
  return (
    enablingRail ||
    'agentCliUpdateMode' in updates ||
    CONSENT_SETTINGS_KEYS.some((key) => key in updates)
  )
}

export function beginPendingConsentMask(
  holder: { pendingConsent?: PendingConsentMask },
  previous: GlobalSettings,
  next: GlobalSettings,
  updates: Partial<GlobalSettings>
): (() => void) | undefined {
  const keys = CONSENT_SETTINGS_KEYS.filter((key) => key in updates)
  if (keys.length === 0) {
    return undefined
  }
  const entry: PendingConsentMask = { previous, next, keys }
  holder.pendingConsent = entry
  return () => {
    if (holder.pendingConsent === entry) {
      holder.pendingConsent = undefined
    }
  }
}

export async function runSettingsFlush(args: {
  ctx: {
    runtime: {
      state: { settings: GlobalSettings }
      runDurableMutation: (
        mutate: () => {
          value: undefined
          persist?: false
          writtenHostIds?: readonly []
          rollback?: () => void
          rollbackOnIndeterminate?: boolean
        }
      ) => Promise<undefined>
    }
    switchWrites: SwitchWrites
    pendingConsent?: PendingConsentMask
  }
  updates: Partial<GlobalSettings>
  options: {
    notifyListeners?: boolean
    originWebContentsId?: number
    shouldUpdate?: (current: GlobalSettings) => boolean
  }
  apply: () => GlobalSettings
  notify: (changed: Partial<GlobalSettings>, originWebContentsId?: number) => void
  getSettings: () => GlobalSettings
}): Promise<GlobalSettings> {
  const { ctx, updates, options } = args
  const { runtime, switchWrites } = ctx
  let changed: [string, unknown][] = []
  let releasePendingConsent: (() => void) | undefined
  const enablingRail =
    updates.experimentalAppRail === true && updates.experimentalActivityCenter === true
  const publishLiveChanges = (originWebContentsId?: number): void => {
    if (options.notifyListeners && changed.length) {
      const live = new Map(Object.entries(runtime.state.settings))
      const matches = changed.filter(([key, value]) => Object.is(live.get(key), value))
      if (matches.length) {
        args.notify(Object.fromEntries(matches), originWebContentsId)
      }
    }
  }
  await runtime.runDurableMutation(() => {
    const previous = runtime.state.settings
    if (options.shouldUpdate && !options.shouldUpdate(previous)) {
      return { value: undefined, persist: false }
    }
    const next = args.apply()
    const previousEntries = new Map(Object.entries(previous))
    changed = Object.entries(next).filter(
      ([key, value]) => Object.hasOwn(updates, key) && !Object.is(previousEntries.get(key), value)
    )
    const rollback = createSettingsFlushRollback(runtime, switchWrites, previous, next, updates)
    releasePendingConsent = beginPendingConsentMask(ctx, previous, next, updates)
    // Never let a later unrelated flush persist an unconfirmed choice.
    return {
      value: undefined,
      writtenHostIds: [],
      rollback: () => {
        rollback()
        releasePendingConsent?.()
        // A later matching edit looked unchanged against the tentative settings.
        if (enablingRail) {
          try {
            publishLiveChanges()
          } catch (error) {
            console.error('[preferences] Settings rollback listener failed:', error)
          }
        }
      },
      rollbackOnIndeterminate: shouldRollbackSettingsOnIndeterminate(updates, enablingRail)
    }
  })
  releasePendingConsent?.()
  publishLiveChanges(options.originWebContentsId)
  return args.getSettings()
}

export function maskPendingConsentSettings(
  settings: GlobalSettings,
  pending: PendingConsentMask | undefined
): GlobalSettings {
  if (!pending) {
    return settings
  }
  let masked: GlobalSettings | null = null
  for (const key of pending.keys) {
    if (!Object.is(settings[key], pending.next[key])) {
      continue
    }
    masked ??= { ...settings }
    if (Object.hasOwn(pending.previous, key)) {
      Object.assign(masked, { [key]: pending.previous[key] })
    } else {
      Reflect.deleteProperty(masked, key)
    }
  }
  return masked ?? settings
}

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
  }
}
