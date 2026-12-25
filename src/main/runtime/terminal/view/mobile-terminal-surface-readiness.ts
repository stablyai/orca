import type { RuntimeMobileSessionCreateTerminalResult } from '../../../../shared/remote-runtime/session-graph/runtime-session-contracts'

export function isReadyMobileTerminalSurface(
  surface: RuntimeMobileSessionCreateTerminalResult | null
): boolean {
  return (
    surface?.tab.status === 'ready' &&
    typeof surface.tab.terminal === 'string' &&
    surface.tab.terminal.length > 0
  )
}
