import { makePaneKey } from '../../../../../shared/workspace-layout/stable-pane-id'
import { useAppStore } from '@/store/index'
import { readKeyedTerminalInputAt } from '@/store/keyed-subscriptions/terminal-input-activity-store'
import { noteTerminalWebglAtlasTyping } from '@/lib/pane-manager/terminal-rendering/terminal-webgl-atlas-rebuild-interaction'

export function recordTerminalUserInputForLeaf(tabId: string, leafId: string): void {
  noteTerminalWebglAtlasTyping()
  try {
    // Hibernation must observe authorized writes that bypass xterm.onData.
    useAppStore.getState().recordTerminalInput(makePaneKey(tabId, leafId))
  } catch {
    // Ignore malformed pane keys; unmatched PTYs keep hibernation conservative.
  }
}

export function readTerminalUserInputAtForLeaf(tabId: string, leafId: string): number | undefined {
  try {
    return readKeyedTerminalInputAt(
      useAppStore.getState().lastTerminalInputAtByPaneKey,
      makePaneKey(tabId, leafId)
    )
  } catch {
    return undefined
  }
}
