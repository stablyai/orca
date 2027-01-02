import { Suspense, useState } from 'react'
import { typingFocusTarget } from '@/components/languages/focus-return'
import { browserGuestActivity } from '@/lib/browser/guest/browser-guest-activity'
import { useAppStore } from '@/store'
import { selectFrontTab } from '@/store/slices/tabs/active-tab-selection'
import { NewWorkspaceComposerModal } from '@/app-shell/workspace-creation/new-workspace-composer-modal-preload'
import { NewWorkspaceComposerLoading } from './NewWorkspaceComposerLoading'

function composerOpener(): HTMLElement | null {
  const target = typingFocusTarget()
  const state = useAppStore.getState()
  if (target || !state.modalData.restoreBrowserFocus) {
    return target
  }
  const tab = selectFrontTab(state)
  if (tab?.contentType !== 'browser') {
    return null
  }
  const pageId = state.browserTabsByWorktree[tab.worktreeId]?.find(
    (workspace) => workspace.id === tab.entityId
  )?.activePageId
  const guest = pageId ? browserGuestActivity.get(pageId) : null
  return guest?.visible ? guest.webview : null
}

export function NewWorkspaceComposerSurface(): React.JSX.Element {
  // Captured above Suspense: on a cold load the loading dialog takes focus before the composer mounts.
  const [opener] = useState(composerOpener)
  return (
    <Suspense fallback={<NewWorkspaceComposerLoading opener={opener} />}>
      <NewWorkspaceComposerModal opener={opener} />
    </Suspense>
  )
}
