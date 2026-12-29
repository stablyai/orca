import { useAppStore } from '@/store'
import { focusTerminalTabSurface } from './focus-terminal-tab-surface'

/** Keyboard focus for a pane switched to by keyboard: a terminal's first shell going forward, the shell
 *  it last used going back; other surfaces focus themselves when their pane becomes active. */
export function revealTabGroupSurface(
  tab: { contentType: string; entityId: string },
  direction: number
): void {
  if (tab.contentType !== 'terminal') {
    return
  }
  const leafIds = document
    .querySelector(`[data-terminal-tab-id="${CSS.escape(tab.entityId)}"]`)
    ?.getAttribute('data-terminal-layout-leaf-ids')
    ?.split(' ')
    .filter(Boolean)
  const lastUsed = useAppStore.getState().terminalLayoutsByTabId?.[tab.entityId]?.activeLeafId
  focusTerminalTabSurface(tab.entityId, (direction > 0 ? leafIds?.[0] : lastUsed) ?? null)
}
