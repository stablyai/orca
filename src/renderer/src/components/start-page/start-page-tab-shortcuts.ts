import { KEYBINDING_DEFINITIONS } from '../../../../shared/keybindings/definitions'
import { keybindingMatchesAction } from '../../../../shared/keybindings/matching'
import type {
  KeybindingActionId,
  KeybindingOverrides,
  KeybindingPlatform
} from '../../../../shared/keybindings/types'
import { isModalBackdropShown } from '@/lib/overlay-interaction/visible-overlay'
import { selectGroupIdBehindStartPage } from '@/lib/workspace/creation/worktree-creation-surface'
import { useAppStore } from '@/store'
import { handleEmptyFloatingWorkspacePanelCloseShortcut } from '@/store/workspaces/floating/floating-workspace-terminal-actions'
import { closeStartPageTab } from './start-page-focus'

/** Commands about the selected tab, which would act on the one under the page. */
const SELECTED_TAB_ACTION_IDS: readonly KeybindingActionId[] = [
  'tab.close',
  'tab.closeAll',
  'tab.rename',
  'tab.moveLeft',
  'tab.moveRight',
  'tab.openQuickCommandsMenu'
]

const OTHER_TAB_ACTION_IDS = KEYBINDING_DEFINITIONS.filter(
  ({ id, scope }) => scope === 'tabs' && !SELECTED_TAB_ACTION_IDS.includes(id)
).map(({ id }) => id)

/** Runs a tab key while the page is the selected tab; true when the workspace's own handler goes on. */
export function handleStartPageTabKeyDown(
  event: KeyboardEvent,
  platform: KeybindingPlatform,
  keybindings: KeybindingOverrides
): boolean {
  const state = useAppStore.getState()
  if (
    event.defaultPrevented ||
    handleEmptyFloatingWorkspacePanelCloseShortcut(state, event, platform, keybindings)
  ) {
    return false
  }
  const matches = (id: KeybindingActionId): boolean =>
    keybindingMatchesAction(id, event, platform, keybindings, { context: 'app' })
  if (matches('tab.close')) {
    if (!isModalBackdropShown()) {
      event.preventDefault()
      if (!event.repeat) {
        closeStartPageTab()
      }
    }
    return false
  }
  if (
    selectGroupIdBehindStartPage(state) === null ||
    !OTHER_TAB_ACTION_IDS.some(matches) ||
    isModalBackdropShown()
  ) {
    return false
  }
  state.leaveStartPage()
  return true
}
