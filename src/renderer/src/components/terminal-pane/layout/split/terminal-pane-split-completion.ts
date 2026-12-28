import { notifyEqualizedTerminalSplit } from '@/lib/terminal/layout/terminal-split-preference'
import { trackTerminalPaneSplit } from '@/diagnostics/telemetry/feature-education-telemetry'
import { useAppStore } from '@/store/index'
import type { TerminalPaneSplitSource } from '../../../../../../shared/feature-education/feature-education-telemetry'

export type TerminalPaneSplitCompletion = {
  source: TerminalPaneSplitSource
  direction: 'vertical' | 'horizontal'
  equalize: boolean | undefined
  telemetrySuppressed?: boolean
}

export function recordCreatedTerminalPaneSplit(
  createdPane: unknown,
  completion: TerminalPaneSplitCompletion
): boolean {
  if (!createdPane) {
    return false
  }
  if (completion.equalize) {
    notifyEqualizedTerminalSplit()
  }
  useAppStore.getState().recordFeatureInteraction('terminal-pane-split')
  if (!completion.telemetrySuppressed) {
    trackTerminalPaneSplit({
      source: completion.source,
      direction: completion.direction
    })
  }
  return true
}
