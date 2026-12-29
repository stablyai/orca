import { useAppStore } from '@/store'
import { appStoreActions } from '@/store/actions'
import type { UnifiedSidebarView } from '#shared/settings/unified-sidebar-view'

let pendingView = Promise.resolve()

/** One at a time, so a quick second choice does not write over the first. */
export function saveUnifiedSidebarView(patch: Partial<UnifiedSidebarView>): void {
  pendingView = pendingView
    .then(async () => {
      const saved = useAppStore.getState().settings?.unifiedSidebarView
      await appStoreActions.updateSettings({ unifiedSidebarView: { ...saved, ...patch } })
    })
    .catch((error) => {
      console.error(error)
    })
}
