import type { GlobalSettings } from '../../../../shared/settings/global-settings-types'
import type { ProfilePreferences, ProfilePreferencesContext } from './profile-preferences'
import { notifySettingsApplied } from './settings-applied-listeners'
import * as conditional from './settings-conditional-update'
import {
  createSettingsFlushRollback,
  shouldRollbackSettingsOnIndeterminate
} from './settings-flush-rollback'

export type SettingsFlushOptions = {
  notifyListeners?: boolean
  originWebContentsId?: number
  deriveUpdates?: (current: GlobalSettings) => Partial<GlobalSettings>
  onCommitted?: () => void
  shouldUpdate?: (current: GlobalSettings) => boolean
  rejectIfSkipped?: boolean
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
  const enablingRail =
    updates.experimentalAppRail === true && updates.experimentalActivityCenter === true
  const publishLiveChanges = (originWebContentsId?: number): void => {
    conditional.publishLiveChanges(
      runtime,
      changed,
      options.notifyListeners,
      originWebContentsId,
      notifySettingsChanged
    )
  }
  let reveal: (() => void) | undefined
  const mutation = runtime.runDurableMutation(() => {
    const previous = runtime.state.settings
    if (options.shouldUpdate && !options.shouldUpdate(previous)) {
      return { value: false, persist: false }
    }
    if (options.deriveUpdates) {
      updates = { ...updates, ...options.deriveUpdates(previous) }
    }
    const next = owner.updateSettings(updates)
    reveal = conditional.stageNamingWrite(previous, next)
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
      value: true,
      writtenHostIds: [],
      rollback: () => {
        context.committedHooks = undefined
        const tentative = runtime.state.settings
        rollback()
        // After the failed save has unwound: a listener may write settings itself.
        queueMicrotask(() => notifySettingsApplied(runtime, tentative))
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
  const applied = await mutation.finally(() => reveal?.())
  context.committedHooks = undefined
  conditional.assertSettingsUpdateApplied(applied, options.rejectIfSkipped)
  options.onCommitted?.()
  publishLiveChanges(options.originWebContentsId)
  return owner.getSettings()
}
