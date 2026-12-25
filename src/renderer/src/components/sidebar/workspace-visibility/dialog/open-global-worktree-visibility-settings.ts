import { GLOBAL_WORKTREE_VISIBILITY_SETTINGS_TARGET_ID } from '@/components/settings/navigation/settings-navigation-types'
import { useAppStore } from '@/store/index'

export function openGlobalWorktreeVisibilitySettings(): void {
  const store = useAppStore.getState()
  store.closeModal()
  store.openSettingsTarget({
    pane: 'general',
    repoId: null,
    sectionId: GLOBAL_WORKTREE_VISIBILITY_SETTINGS_TARGET_ID
  })
  store.openSettingsPage()
}
