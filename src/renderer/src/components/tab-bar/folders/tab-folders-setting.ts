import { useAppStoreKey } from '@/store/use-app-store-keys'
import { areTabFoldersEnabled } from '../../../../../shared/workspace-layout/tab-groups/tab-folder-settings'

// Why: the setting only hides folders; they stay in main's layout and come back when it is on.
export function useTabFoldersEnabled(): boolean {
  return useAppStoreKey('settings', (settings) => areTabFoldersEnabled({ settings }))
}
