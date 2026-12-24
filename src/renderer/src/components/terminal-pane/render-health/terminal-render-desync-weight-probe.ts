import { recordTerminalWebglDiagnostic } from '../../../../../shared/terminal/diagnostics/terminal-webgl-diagnostics'
import { resolveTerminalFontWeights } from '../../../../../shared/terminal/appearance/terminal-fonts'
import { hasDeferredPaneMetricOptions } from '@/lib/pane-manager/terminal-fit/pane-metric-options-deferral'
import type { ManagedPane } from '@/lib/pane-manager/pane-manager-types'

function stringOrNull(value: string | number | undefined): string | null {
  return value === undefined ? null : String(value)
}

/** Always compare reveal-time live weights with settings; skip legitimate pending metric deferrals. Read passed settings to keep unit imports lean, and record nothing on healthy panes. */
export function auditPaneWeightParity(
  panes: Iterable<ManagedPane>,
  settings: { terminalFontWeight?: number; terminalFontWeightBold?: number } | null | undefined
): void {
  if (!settings) {
    return
  }
  const expected = resolveTerminalFontWeights(
    settings.terminalFontWeight,
    settings.terminalFontWeightBold
  )
  for (const pane of panes) {
    if (hasDeferredPaneMetricOptions(pane)) {
      continue
    }
    const live = pane.terminal.options
    const liveWeight = stringOrNull(live.fontWeight)
    const liveBold = stringOrNull(live.fontWeightBold)
    if (
      liveWeight === String(expected.fontWeight) &&
      liveBold === String(expected.fontWeightBold)
    ) {
      continue
    }
    recordTerminalWebglDiagnostic('terminal-weight-parity-mismatch', {
      paneId: pane.id,
      liveFontWeight: liveWeight,
      liveFontWeightBold: liveBold,
      expectedFontWeight: expected.fontWeight,
      expectedFontWeightBold: expected.fontWeightBold
    })
  }
}
