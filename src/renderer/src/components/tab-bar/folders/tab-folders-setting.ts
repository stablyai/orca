import { useAppStoreKey } from '@/store/use-app-store-keys'
import type { AppState } from '@/store/types'

// Why: the setting only hides folders; they stay in main's layout and come back when it is on.
type TabFoldersSetting = Pick<NonNullable<AppState['settings']>, 'tabFoldersEnabled'> | null

function enabledIn(settings: TabFoldersSetting): boolean {
  return settings?.tabFoldersEnabled !== false
}

export function areTabFoldersEnabled(state: { settings: TabFoldersSetting }): boolean {
  return enabledIn(state.settings)
}

export function useTabFoldersEnabled(): boolean {
  return useAppStoreKey('settings', enabledIn)
}
