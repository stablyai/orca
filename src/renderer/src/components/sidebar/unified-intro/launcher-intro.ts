import { toast } from 'sonner'
import { create } from 'zustand'
import { translate } from '@/i18n/i18n'
import { isMainWindow } from '@/lib/workspace/ownership/window-ownership-client'
import { useAppStore } from '@/store'
import { appStoreActions } from '@/store/actions'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { showsThreadListOnly } from '#shared/settings/unified-sidebar-view'
import { offersUnifiedSidebar } from '#shared/settings/unified-sidebar-intro'

export type LauncherOutro = 'tried' | 'later'

/** `open` runs from Try it until its hint is answered or the launcher is left; `outro` is the card after an answer. */
export const useLauncherIntro = create<{
  deferred: boolean
  saving: boolean
  open: boolean
  outro: LauncherOutro | null
}>(() => ({
  deferred: false,
  saving: false,
  open: false,
  outro: null
}))

/** Other one-time prompts wait their turn. */
export function useUnifiedIntroShowing(): boolean {
  const offered = useAppStoreKey('settings', offersUnifiedSidebar)
  const showing = useLauncherIntro(
    (state) => (!state.deferred && offered) || state.saving || state.open || state.outro !== null
  )
  return isMainWindow() && showing
}

export function openUnifiedSidebarSetting(): void {
  appStoreActions.openSettingsTarget({
    pane: 'experimental',
    repoId: null,
    sectionId: 'experimental-unified-sidebar'
  })
  appStoreActions.openSettingsPage()
}

export const closeOutro = (): void => useLauncherIntro.setState({ outro: null })

export function showIntroSaveError(): void {
  toast.error(
    translate('sidebar.unified.intro.failed', 'Could not save the new sidebar. Try again.')
  )
}

/** Ends the introduction with the way back, however it ended. */
export function finishLauncherIntro(): void {
  if (!useLauncherIntro.getState().open) {
    return
  }
  const on = useAppStore.getState().settings?.experimentalUnifiedSidebar === true
  useLauncherIntro.setState({ open: false, outro: on ? 'tried' : null })
}

export async function showThreadsList(): Promise<void> {
  const view = useAppStore.getState().settings?.unifiedSidebarView
  await appStoreActions.updateSettingsOrThrow({
    unifiedSidebarView: { ...view, workspaces: false }
  })
  if (!showsThreadListOnly(useAppStore.getState().settings)) {
    await appStoreActions.fetchSettings()
    if (!showsThreadListOnly(useAppStore.getState().settings)) {
      throw new Error('Threads view was not enabled')
    }
  }
}
