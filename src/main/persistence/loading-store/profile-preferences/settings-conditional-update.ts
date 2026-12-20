import type { GlobalSettings } from '../../../../shared/settings/global-settings-types'
import type { StoreRuntimeState } from '../store-runtime-state'

export function assertSettingsUpdateApplied(applied: boolean, rejectIfSkipped?: boolean): void {
  if (!applied && rejectIfSkipped) {
    throw new Error('Settings update was superseded before it could be saved.')
  }
}

export function publishLiveChanges(
  runtime: Pick<StoreRuntimeState, 'state'>,
  changed: readonly [string, unknown][],
  notifyListeners: boolean | undefined,
  originWebContentsId: number | undefined,
  notify: (updates: Partial<GlobalSettings>, originWebContentsId?: number) => void
): void {
  if (notifyListeners && changed.length) {
    const live = new Map(Object.entries(runtime.state.settings))
    const matches = changed.filter(([key, value]) => Object.is(live.get(key), value))
    if (matches.length) {
      notify(Object.fromEntries(matches), originWebContentsId)
    }
  }
}

type NamingJournal = NonNullable<GlobalSettings['remoteHostChatNamingPushState']>
const pendingNamingWrites = new WeakMap<NamingJournal, NamingJournal | undefined>()

export function visibleSettings(settings: GlobalSettings): GlobalSettings {
  const journal = settings.remoteHostChatNamingPushState
  // A replacement registration must seed its journal from the last confirmed write.
  return journal && pendingNamingWrites.has(journal)
    ? { ...settings, remoteHostChatNamingPushState: pendingNamingWrites.get(journal) }
    : settings
}

export function stageNamingWrite(
  previous: GlobalSettings,
  next: GlobalSettings
): (() => void) | undefined {
  const journal = next.remoteHostChatNamingPushState
  if (!journal || journal === previous.remoteHostChatNamingPushState) {
    return undefined
  }
  pendingNamingWrites.set(journal, previous.remoteHostChatNamingPushState)
  return () => {
    pendingNamingWrites.delete(journal)
  }
}
