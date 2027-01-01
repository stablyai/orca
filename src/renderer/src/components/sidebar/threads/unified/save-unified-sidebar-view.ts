import { toast } from 'sonner'
import { translate } from '@/i18n/i18n'
import { useAppStore } from '@/store'
import { appStoreActions } from '@/store/actions'
import {
  hasNoChatStartChoice,
  type UnifiedSidebarView
} from '#shared/settings/unified-sidebar-view'

let pendingView = Promise.resolve()

/** One at a time, so a quick second choice does not write over the first. */
function enqueueView(patch: Partial<UnifiedSidebarView>): Promise<void> {
  pendingView = pendingView
    .then(async () => {
      const { settings } = useAppStore.getState()
      if (patch.newChatsStartIn && !hasNoChatStartChoice(settings)) {
        return
      }
      await appStoreActions.updateSettingsOrThrow({
        unifiedSidebarView: { ...settings?.unifiedSidebarView, ...patch }
      })
    })
    .catch((error) => {
      console.error(error)
      toast.error(
        translate(
          'settings.sidebarSections.intro.failed',
          'Could not save sidebar settings. Try again.'
        )
      )
    })
  return pendingView
}

export function saveUnifiedSidebarView(patch: Partial<UnifiedSidebarView>): void {
  void enqueueView(patch)
}

export function saveChatStartChoice(
  newChatsStartIn: UnifiedSidebarView['newChatsStartIn']
): Promise<void> {
  return enqueueView({ newChatsStartIn })
}
