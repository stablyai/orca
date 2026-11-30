import { useAppStore } from '@/store'

export function openManageProjectsSettings(repoId?: string | null): void {
  const state = useAppStore.getState()
  const targetRepoId = repoId || state.repos[0]?.id || null
  state.openSettingsTarget(
    targetRepoId ? { pane: 'repo', repoId: targetRepoId } : { pane: 'general', repoId: null }
  )
  state.openSettingsPage()
  state.closeModal()
}

export function openManageHostsSettings(): void {
  const state = useAppStore.getState()
  state.openSettingsTarget({ pane: 'servers', repoId: null })
  state.openSettingsPage()
  state.closeModal()
}
