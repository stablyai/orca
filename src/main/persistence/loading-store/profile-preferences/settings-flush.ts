import type { GlobalSettings } from '../../../../shared/settings/global-settings-types'
import type { PrimaryStateWriteOperations } from '../profile-writing/primary-state-writes'
import type { StoreRuntimeState } from '../store-runtime-state'
import {
  createSettingsFlushRollback,
  recordSwitchWrites,
  shouldRollbackSettingsOnIndeterminate,
  type SwitchWrites
} from './settings-flush-rollback'

export type SettingsFlushOptions = {
  notifyListeners?: boolean
  originWebContentsId?: number
  deriveUpdates?: (current: GlobalSettings) => Partial<GlobalSettings>
  onCommitted?: () => void
  shouldUpdate?: (current: GlobalSettings) => boolean
}

type AgentHookSettings = Pick<
  GlobalSettings,
  'agentHookAdmission' | 'agentHookRemovalPending' | 'agentStatusHooksEnabled' | 'disabledTuiAgents'
>

/** Settings writes that wait for disk, and take the change back when it cannot be saved. */
export class SettingsFlush {
  private readonly switchWrites: SwitchWrites = {}
  /** The agent hook settings on disk, while a save that changes them is still tentative. */
  private committedHooks: AgentHookSettings | undefined

  constructor(
    private readonly runtime: Pick<StoreRuntimeState, 'settingsListeners' | 'state'>,
    private readonly writes: Pick<PrimaryStateWriteOperations, 'runDurableMutation'>
  ) {}

  /** The live settings, but with agent hook settings only once they are saved. */
  confirmedSettings(): GlobalSettings {
    const { settings } = this.runtime.state
    return this.committedHooks ? { ...settings, ...this.committedHooks } : settings
  }

  /** A later explicit choice survives the rollback of an earlier failed save. */
  recordWrite(updates: Partial<GlobalSettings>): void {
    recordSwitchWrites(this.switchWrites, updates)
  }

  async flush(
    updates: Partial<GlobalSettings>,
    options: SettingsFlushOptions,
    apply: (updates: Partial<GlobalSettings>) => GlobalSettings,
    notifySettingsChanged: (updates: Partial<GlobalSettings>, origin?: number) => void
  ): Promise<GlobalSettings> {
    const { runtime } = this
    let changed: [string, unknown][] = []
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
    await this.writes.runDurableMutation(() => {
      const previous = runtime.state.settings
      if (options.shouldUpdate && !options.shouldUpdate(previous)) {
        return { value: undefined, persist: false }
      }
      if (options.deriveUpdates) {
        updates = { ...updates, ...options.deriveUpdates(previous) }
      }
      const next = apply(updates)
      // Launches and startup can read settings while a durable save is still tentative.
      if (
        updates.agentHookAdmission?.version === 3 ||
        'agentHookRemovalPending' in updates ||
        (previous.agentHookAdmission?.version === 3 && 'disabledTuiAgents' in updates)
      ) {
        this.committedHooks = {
          agentHookAdmission: previous.agentHookAdmission,
          agentHookRemovalPending: previous.agentHookRemovalPending,
          agentStatusHooksEnabled: previous.agentStatusHooksEnabled,
          disabledTuiAgents: previous.disabledTuiAgents
        }
      }
      const previousEntries = new Map(Object.entries(previous))
      const updateKeys = new Set(Object.keys(updates))
      changed = Object.entries(next).filter(
        ([key, value]) => updateKeys.has(key) && !Object.is(previousEntries.get(key), value)
      )
      const rollback = createSettingsFlushRollback(
        runtime,
        this.switchWrites,
        previous,
        next,
        updates
      )
      // Never let a later unrelated flush persist an unconfirmed choice.
      return {
        value: undefined,
        writtenHostIds: [],
        rollback: () => {
          this.committedHooks = undefined
          const tentative = runtime.state.settings
          rollback()
          // After the failed save has unwound: a listener may write settings itself.
          queueMicrotask(() =>
            runtime.settingsListeners.settingsApplied(tentative, runtime.state.settings)
          )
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
          !!this.committedHooks || shouldRollbackSettingsOnIndeterminate(updates, enablingRail)
      }
    })
    this.committedHooks = undefined
    options.onCommitted?.()
    publishLiveChanges(options.originWebContentsId)
    return this.confirmedSettings()
  }
}
