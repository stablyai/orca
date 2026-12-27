import type { ManagedPane } from '@/lib/pane-manager/pane-manager-types'
import type { PaneManager } from '@/lib/pane-manager/pane-manager'
import { isInsideNativeChatCover } from '@/lib/pane-manager/pane-focus/native-chat-covered-pane'

/** Resolve keyboard ownership from the focused surface before using manager state. */
export function resolveTerminalKeyboardPane(
  manager: Pick<PaneManager, 'getActivePane' | 'getPanes'>,
  target: EventTarget | null
): ManagedPane | null {
  if (typeof Node !== 'undefined' && target instanceof Node) {
    // The composer is portaled into its pane beside xterm. A removed cover has no fallback owner.
    if (isInsideNativeChatCover(target)) {
      return manager.getPanes().find((pane) => pane.container.contains(target)) ?? null
    }
    const focusedPane = manager
      .getPanes()
      .find((pane) => pane.terminal.element?.contains(target) === true)
    if (focusedPane) {
      return focusedPane
    }
  }
  return manager.getActivePane() ?? manager.getPanes()[0] ?? null
}

export function synchronizeTerminalKeyboardPane(
  manager: Pick<PaneManager, 'getActivePane' | 'getPanes' | 'setActivePane'>,
  target: EventTarget | null
): ManagedPane | null {
  const pane = resolveTerminalKeyboardPane(manager, target)
  if (pane && manager.getActivePane()?.id !== pane.id) {
    manager.setActivePane(pane.id, { focus: false })
  }
  return pane
}
