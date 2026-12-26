import { PanelsTopLeft } from 'lucide-react'
import { ContextMenuItem } from '@/components/ui/context-menu'
import { floatingWorkspaceUnavailableReason } from '@/store/workspaces/floating/floating-workspace-availability'
import { revealFloatingWorkspacePanel } from '@/store/workspaces/floating/floating-workspace-panel-reveal'
import { openWorkspaceBrowserTab } from '@/lib/browser/workspace/workspace-browser-tab-open'
import { showBrowserOpenFailure } from '@/lib/browser/workspace/workspace-browser-open-failure-toast'
import { useTranslate } from '@/i18n/use-translate'
import { useAppStore } from '@/store'
import { useAppStoreFields } from '@/store/use-app-store-keys'
import { selectFloatingWorkspaceEnabled } from '@/store/workspaces/floating/floating-workspace-panel-selector'
import { FLOATING_TERMINAL_WORKTREE_ID } from '../../../../../shared/workspace/identity/floating-workspace-id'
import type { BrowserWorkspace } from '../../../../../shared/browser/workspaces/browser-workspace-types'
import { useOpenableBrowserTabUrl } from './use-browser-tab-openable-url'

/** Mounted only while the tab menu is open; opens this page's address as a new Floating Workspace
 *  browser tab on this desktop, leaving the source tab in place. */
export function BrowserTabOpenInFloatingWorkspaceItem({
  tab
}: {
  tab: BrowserWorkspace
}): React.JSX.Element | null {
  const t = useTranslate()
  const floatingEnabled = useAppStoreFields(
    ['settings', 'floatingWorkspaceEnabledForWindow'],
    selectFloatingWorkspaceEnabled
  )
  const { url } = useOpenableBrowserTabUrl(tab)
  // No offer for a tab that already lives there, with the feature off, or outside the desktop app.
  if (
    tab.worktreeId === FLOATING_TERMINAL_WORKTREE_ID ||
    !floatingEnabled ||
    floatingWorkspaceUnavailableReason(t) !== null
  ) {
    return null
  }
  return (
    <ContextMenuItem
      onSelect={() => {
        if (!url) {
          return
        }
        const state = useAppStore.getState()
        openWorkspaceBrowserTab({
          workspaceId: FLOATING_TERMINAL_WORKTREE_ID,
          url,
          targetGroupId: state.activeGroupIdByWorktree[FLOATING_TERMINAL_WORKTREE_ID],
          intent: { kind: 'url' },
          waitForLayout: true
        })
          .then(() => {
            const current = useAppStore.getState()
            if (selectFloatingWorkspaceEnabled(current)) {
              revealFloatingWorkspacePanel(current)
            }
          })
          .catch(showBrowserOpenFailure)
      }}
      disabled={!url}
    >
      <PanelsTopLeft className="size-3.5" />
      {t('components.tab.bar.BrowserTab.openInFloatingWorkspace', 'Open in Floating Workspace')}
    </ContextMenuItem>
  )
}
