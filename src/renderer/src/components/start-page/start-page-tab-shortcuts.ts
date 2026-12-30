import { KEYBINDING_DEFINITIONS } from '#shared/keybindings/definitions'
import { keybindingMatchesAction } from '#shared/keybindings/matching'
import type {
  KeybindingActionId,
  KeybindingOverrides,
  KeybindingPlatform,
  PhysicalModifierToken
} from '#shared/keybindings/types'
import { isModalBackdropShown } from '@/lib/overlay-interaction/visible-overlay'
import {
  hasVisiblePendingCreation,
  selectGroupIdBehindStartPage
} from '@/lib/workspace/creation/worktree-creation-surface'
import { useAppStore } from '@/store'
import { handleEmptyFloatingWorkspacePanelCloseShortcut } from '@/store/workspaces/floating/floating-workspace-terminal-actions'
import { closeStartPage } from './start-page-focus'

/** Commands about the selected tab, or routed outside handleTerminalWorkspaceKeyDown. */
const IGNORED_START_PAGE_TAB_ACTION_IDS: readonly KeybindingActionId[] = [
  'tab.close',
  'tab.closeAll',
  'tab.rename',
  'tab.moveLeft',
  'tab.moveRight',
  'tab.openQuickCommandsMenu',
  'tab.openMarkdown',
  'tab.selectByIndex'
]

const OTHER_TAB_ACTION_IDS = KEYBINDING_DEFINITIONS.filter(
  ({ id, scope }) => scope === 'tabs' && !IGNORED_START_PAGE_TAB_ACTION_IDS.includes(id)
).map(({ id }) => id)

/** Runs a tab key while the page is shown; true when the workspace's own handler goes on. */
export function handleStartPageTabKeyDown(
  event: KeyboardEvent,
  platform: KeybindingPlatform,
  keybindings: KeybindingOverrides,
  reopenLastClosedTab: () => void,
  options?: {
    doubleTapModifier?: PhysicalModifierToken
    mobileEmulatorEnabled?: boolean
  }
): boolean {
  const state = useAppStore.getState()
  if (
    event.defaultPrevented ||
    handleEmptyFloatingWorkspacePanelCloseShortcut(state, event, platform, keybindings)
  ) {
    return false
  }
  const shortcutInput = options?.doubleTapModifier
    ? { doubleTapModifier: options.doubleTapModifier }
    : event
  const matches = (id: KeybindingActionId): boolean =>
    keybindingMatchesAction(id, shortcutInput, platform, keybindings, { context: 'app' })
  if (matches('tab.close')) {
    if (!isModalBackdropShown()) {
      event.preventDefault()
      if (!event.repeat) {
        closeStartPage()
      }
    }
    return false
  }
  if (
    state.activeWorktreeId === null &&
    !hasVisiblePendingCreation(state) &&
    matches('tab.reopenClosed')
  ) {
    if (!isModalBackdropShown()) {
      event.preventDefault()
      if (!event.repeat) {
        // The page stays up unless a tab comes back; opening its workspace leaves the page.
        reopenLastClosedTab()
      }
    }
    return false
  }
  const mobileEmulatorEnabled = options?.mobileEmulatorEnabled === true
  if (
    selectGroupIdBehindStartPage(state) === null ||
    !OTHER_TAB_ACTION_IDS.some(
      (id) => (id !== 'tab.newSimulator' || mobileEmulatorEnabled) && matches(id)
    ) ||
    isModalBackdropShown()
  ) {
    return false
  }
  state.leaveStartPage()
  return true
}
