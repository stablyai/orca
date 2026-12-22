import type { GlobalSettings } from '../../../../shared/settings/global-settings-types'
import type { CredentialProtectionRefusedError } from '../../../../shared/secure-storage/credential-protection-requirement'
import type { ProfilePreferences, ProfilePreferencesContext } from './profile-preferences'
import {
  applyUpdateCapturingRefusal,
  assertCookieReplacementDurable,
  createSettingsFlushRollback,
  shouldRollbackSettingsOnIndeterminate
} from './settings-flush-rollback'

export type SettingsFlushOptions = {
  notifyListeners?: boolean
  originWebContentsId?: number
  deriveUpdates?: (current: GlobalSettings) => Partial<GlobalSettings>
  onCommitted?: () => void
  shouldUpdate?: (current: GlobalSettings) => boolean
}

export async function flushProfileSettings(
  context: ProfilePreferencesContext,
  owner: ProfilePreferences,
  updates: Partial<GlobalSettings>,
  options: SettingsFlushOptions,
  notifySettingsChanged: (updates: Partial<GlobalSettings>, origin?: number) => void
): Promise<GlobalSettings> {
  const { runtime, switchWrites } = context
  let changed: [string, unknown][] = []
  const refusalBox: { refusal?: CredentialProtectionRefusedError } = {}
  const enablingRail =
    updates.experimentalAppRail === true && updates.experimentalActivityCenter === true
  const publishLiveChanges = (originWebContentsId?: number): void => {
    if (options.notifyListeners && changed.length) {
      const live = new Map(Object.entries(runtime.state.settings))
      const matches = changed.filter(([key, value]) => Object.is(live.get(key), value))
      if (matches.length) {
        notifySettingsChanged(Object.fromEntries(matches), originWebContentsId)
      }
    }
  }
  await runtime.runDurableMutation(() => {
    const previous = runtime.state.settings
    if (options.shouldUpdate && !options.shouldUpdate(previous)) {
      return { value: undefined, persist: false }
    }
    if (options.deriveUpdates) {
      updates = { ...updates, ...options.deriveUpdates(previous) }
    }
    const next = applyUpdateCapturingRefusal(() => owner.updateSettings(updates), refusalBox)
    if (!next) {
      return { value: undefined, persist: false }
    }
    // Launches and startup can read settings while a durable save is still tentative.
    if (
      updates.agentHookAdmission?.version === 3 ||
      (previous.agentHookAdmission?.version === 3 && 'disabledTuiAgents' in updates)
    ) {
      context.committedHooks = {
        agentHookAdmission: previous.agentHookAdmission,
        agentStatusHooksEnabled: previous.agentStatusHooksEnabled,
        disabledTuiAgents: previous.disabledTuiAgents
      }
    }
    const previousEntries = new Map(Object.entries(previous))
    const updateKeys = new Set(Object.keys(updates))
    changed = Object.entries(next).filter(
      ([key, value]) => updateKeys.has(key) && !Object.is(previousEntries.get(key), value)
    )
    const rollback = createSettingsFlushRollback(runtime, switchWrites, previous, next, updates)
    // Never let a later unrelated flush persist an unconfirmed choice.
    return {
      value: undefined,
      writtenHostIds: [],
      rollback: () => {
        context.committedHooks = undefined
        rollback()
        // A later matching edit looked unchanged against the tentative settings.
        if (enablingRail) {
          try {
            publishLiveChanges()
          } catch (error) {
            console.error('[preferences] Settings rollback listener failed:', error)
          }
        }
      },
      rollbackOnIndeterminate:
        !!context.committedHooks || shouldRollbackSettingsOnIndeterminate(updates, enablingRail)
    }
  })
  context.committedHooks = undefined
  if (refusalBox.refusal) {
    throw refusalBox.refusal
  }
  options.onCommitted?.()
  publishLiveChanges(options.originWebContentsId)
  assertCookieReplacementDurable(runtime.protectedSecrets, updates.opencodeSessionCookie)
  return owner.getSettings()
}
