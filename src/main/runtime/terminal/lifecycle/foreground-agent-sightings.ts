import type { TerminalAgent } from '../../../../shared/agent-status/identity/terminal-agent'
import type { LaunchedAgentForeground } from '../wait/launched-agent-foreground'
import type { RuntimePtyWorktreeRecord } from '../records/runtime-terminal-state-records'

export function recordForegroundAgent(
  pty: RuntimePtyWorktreeRecord,
  agent: TerminalAgent | null
): void {
  pty.foregroundAgent = agent
  if (agent) {
    pty.foregroundAgentSightings = (pty.foregroundAgentSightings ?? 0) + 1
  }
}

/** An agent seen while the read was held may have started after the shell it found. */
export async function readForegroundPastSightings(
  pty: RuntimePtyWorktreeRecord | undefined,
  read: () => Promise<LaunchedAgentForeground>
): Promise<LaunchedAgentForeground> {
  const sightings = pty?.foregroundAgentSightings
  const foreground = await read()
  return foreground === 'shell' && pty?.foregroundAgentSightings !== sightings
    ? 'unknown'
    : foreground
}
