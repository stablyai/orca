import type { ListSessionsResult } from '../protocol/daemon-rpc-contract'
import type { TerminalHost } from '../terminal-host/terminal-host'
import type { ProviderRelayHost } from '../provider-relay/provider-relay-host'

export function listSessionInventoryReply(
  options: {
    host: Pick<TerminalHost, 'listSessions'>
    relays: Pick<ProviderRelayHost, 'sessionCounts'>
  },
  sessionIds: string[] | undefined,
  exitWatchId: string | undefined
): ListSessionsResult {
  return {
    sessions: options.host.listSessions(sessionIds),
    ...(exitWatchId ? { exitWatchId } : {}),
    // Targeted reads ask about named PTYs only; skipping relay counts avoids walking every relay per lookup.
    ...(sessionIds !== undefined ? {} : options.relays.sessionCounts())
  }
}
