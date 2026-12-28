import {
  TERMINAL_LIMIT_RUNTIME_CAPABILITY,
  type TerminalLimitStatus,
  type TerminalLimitUpdate
} from '../../../../../../shared/terminal/runtime-policy/terminal-limit-policy'
import { callHostRoute } from '@/runtime/rpc/calls/host-route-call'
import type { HostRoute } from '@/runtime/rpc/targets/runtime-client-target'

export async function readTerminalLimit(
  route: HostRoute,
  signal: AbortSignal
): Promise<TerminalLimitStatus | null> {
  const host = await callHostRoute(route, 'status.get', undefined, { signal })
  if (!host.capabilities?.includes(TERMINAL_LIMIT_RUNTIME_CAPABILITY)) {
    return null
  }
  return callHostRoute<TerminalLimitStatus | null>(route, 'terminalDaemon.limit', undefined, {
    signal
  })
}

export function saveTerminalLimit(
  route: HostRoute,
  update: TerminalLimitUpdate,
  signal: AbortSignal
): Promise<TerminalLimitStatus | null> {
  return callHostRoute<TerminalLimitStatus | null>(route, 'terminalDaemon.setLimit', update, {
    signal
  })
}
