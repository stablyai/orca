import { useAppStoreFields } from '@/store/use-app-store-keys'
import { showsProjectChats } from '../../../../../../shared/sidebar-list/project-tree-settings'

/** Whether the sidebar draws the project tree right now. */
export function useShowsProjectChats(): boolean {
  return useAppStoreFields(['settings', 'groupBy'], (s) => showsProjectChats(s.settings, s.groupBy))
}
