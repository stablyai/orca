import { mcpServerSetKey } from '../../../mcp-servers/mcp-server-set-key'
import type { StructuredAgentSessionAdapter } from '../../../native-chat/agent-session-wire/providers/structured-agent-session-adapter'
import type { PiRelayedRun } from './pi-relay-launch'

/**
 * The bot-tools servers Pi's extension reads (its `servers` config, by name), keyed for the launch
 * note: a kept Pi whose note keys others lacks the tools a launch now gives. Each server's whole
 * entry is keyed, so any change to it counts. '' when it can't be keyed, which matches no note.
 */
export async function piRelayToolsKey(servers: string | undefined): Promise<string> {
  try {
    const parsed: unknown = servers === undefined ? {} : JSON.parse(servers)
    if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
      return ''
    }
    return await mcpServerSetKey(
      Object.entries(parsed).map(([name, entry]) => ({ name, env: entry }))
    )
  } catch {
    return ''
  }
}

/** The adapter's `keptLaunchOutgrown`: a kept Pi's answer; a spawned one's protects nothing. */
export function piKeptLaunchOutgrown(
  sessions: ReadonlyMap<string, { readonly relayed: PiRelayedRun | null }>
): NonNullable<StructuredAgentSessionAdapter['keptLaunchOutgrown']> {
  return (id, toolsOutdated, owesWork) =>
    sessions.get(id)?.relayed?.launchOutgrown(toolsOutdated, owesWork)
}
