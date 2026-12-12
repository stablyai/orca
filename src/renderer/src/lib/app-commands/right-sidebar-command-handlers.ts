import * as rightSidebarVisibility from '@/components/right-sidebar/visibility/right-sidebar-visibility'
import type { ActiveRightSidebarTab } from '../../../../shared/ui-chrome/ui-chrome-types'
import type { KeybindingActionId } from '../../../../shared/keybindings/types'
import {
  canOpenActivePullRequestTab,
  openActivePullRequestTab
} from '../source-control/review/pull-request-tab'

type ClaimCommand = (actionId: KeybindingActionId, run: () => void) => boolean

export function createRightSidebarCommandEntries({
  activeView,
  rightSidebarRevealable,
  claim,
  revealRightSidebarTab,
  toggleRightSidebar,
  showRightSidebarFiles,
  showRightSidebarSearch
}: {
  activeView: Parameters<typeof rightSidebarVisibility.canShowRightSidebarForView>[0]
  rightSidebarRevealable: boolean
  claim: ClaimCommand
  revealRightSidebarTab: (actionId: KeybindingActionId, tab: ActiveRightSidebarTab) => boolean
  toggleRightSidebar: () => void
  showRightSidebarFiles: () => void
  showRightSidebarSearch: () => void
}): [KeybindingActionId, () => boolean][] {
  return [
    [
      'sidebar.right.toggle',
      () =>
        rightSidebarVisibility.canShowRightSidebarForView(activeView)
          ? claim('sidebar.right.toggle', toggleRightSidebar)
          : false
    ],
    [
      'sidebar.explorer.toggle',
      () =>
        rightSidebarRevealable ? claim('sidebar.explorer.toggle', showRightSidebarFiles) : false
    ],
    [
      'sidebar.search.toggle',
      () =>
        rightSidebarRevealable ? claim('sidebar.search.toggle', showRightSidebarSearch) : false
    ],
    [
      'sidebar.sourceControl.toggle',
      () =>
        // Why: the terminal's own find bar owns this chord while it is open.
        document.querySelector('[data-terminal-search-root]')
          ? false
          : revealRightSidebarTab('sidebar.sourceControl.toggle', 'source-control')
    ],
    [
      'sidebar.checks.toggle',
      () =>
        rightSidebarRevealable && canOpenActivePullRequestTab()
          ? claim('sidebar.checks.toggle', openActivePullRequestTab)
          : false
    ],
    ['sidebar.ports.toggle', () => revealRightSidebarTab('sidebar.ports.toggle', 'ports')]
  ]
}
