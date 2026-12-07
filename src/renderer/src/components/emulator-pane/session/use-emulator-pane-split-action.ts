import { useAppStore } from '@/store/index'
import { isEmulatorPaneOwnedHere } from '@/lib/simulator/runtime/emulator-pane-ownership'
import { openIndependentEmulatorPane } from '@/lib/simulator/tabs/ensure-simulator-tab'
import { ORCA_LAYOUT_OWNER_IS_MAIN } from '../../../../../shared/workspace-layout/layout-owner-switch'

/** Pane bindings are this desktop's own; paired, SSH and unresolved workspaces keep one pane. */
export function useEmulatorPaneSplitAction(
  worktreeId: string,
  tabId: string | undefined
): (() => void) | undefined {
  const available = useAppStore(
    (state) => !!tabId && !ORCA_LAYOUT_OWNER_IS_MAIN && isEmulatorPaneOwnedHere(state, worktreeId)
  )
  if (!available || !tabId) {
    return undefined
  }
  // openIndependentEmulatorPane re-checks ownership at click time.
  return () => void openIndependentEmulatorPane(worktreeId, tabId)
}
