import type { OrcaRuntimeService } from '../../../../../../orca-runtime'

/** How long after launch a reused pane's agent still mid-turn may keep renewing its readiness deadline. */
export const REUSED_TERMINAL_MAX_WAIT_MS = 2 * 60 * 60_000

/** Whether a reused pane's agent is still running a turn, so its readiness deadline may be renewed. */
export async function reusedTerminalAgentWorking(
  runtime: Pick<OrcaRuntimeService, 'getTerminalAgentStatus'>,
  handle: string
): Promise<boolean> {
  const status = await runtime.getTerminalAgentStatus(handle).catch(() => null)
  return Boolean(status?.isRunningAgent && status.status === 'working')
}
