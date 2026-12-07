import { useMemo } from 'react'
import { emulatorRuntimeTarget } from '@/lib/simulator/runtime/emulator-runtime-target'
import { openIndependentEmulatorPane } from '@/lib/simulator/tabs/ensure-simulator-tab'
import { ORCA_LAYOUT_OWNER_IS_MAIN } from '../../../../../shared/workspace-layout/layout-owner-switch'

/** Pane bindings are this desktop's own; a paired server's simulator keeps one per workspace. */
export function useEmulatorPaneSplitAction(
  worktreeId: string,
  tabId: string | undefined
): (() => void) | undefined {
  return useMemo(() => {
    if (!tabId || ORCA_LAYOUT_OWNER_IS_MAIN) {
      return undefined
    }
    try {
      if (emulatorRuntimeTarget(worktreeId).kind !== 'local') {
        return undefined
      }
    } catch {
      return undefined
    }
    return () => {
      openIndependentEmulatorPane(worktreeId, tabId)
    }
  }, [tabId, worktreeId])
}
