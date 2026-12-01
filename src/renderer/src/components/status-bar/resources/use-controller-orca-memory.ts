import { useAppStore } from '../../../store/index'
import type { MemorySnapshot } from '../../../../../shared/diagnostics/process-stats-types'
import { isStatusBarMemoryShown } from '../../../../../shared/diagnostics/status-bar-memory-settings'
import { isWebClientLocation } from '@/app-shell/platform/web-client-location'
import { acceptMemorySnapshot } from './accept-memory-snapshot'
import { orcaMemorySampleOf } from './popover/resource-owner-split'
import { useStatusBarOrcaMemory } from './use-status-bar-orca-memory'

/**
 * The status bar's Orca figure as the Resource Manager segment wires it: on when the setting is and
 * this is the desktop app (the web client has no local Orca processes, so it never asks), reading the
 * same snapshot the panel's Orca row renders, so they cannot differ.
 */
export function useControllerOrcaMemory(snapshot: MemorySnapshot | null): {
  shown: boolean
  label: string | null
  onLookedAt: () => void
} {
  const showStatusBarMemory = useAppStore(
    (s) => s.settings != null && isStatusBarMemoryShown(s.settings)
  )
  const shown = showStatusBarMemory && !isWebClientLocation()
  const { label, onLookedAt } = useStatusBarOrcaMemory({
    enabled: shown,
    sample: snapshot ? orcaMemorySampleOf(snapshot) : null,
    onSnapshot: acceptMemorySnapshot
  })
  return { shown, label, onLookedAt }
}
