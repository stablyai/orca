import type { StructuredAgentSessionHost } from '../../../native-chat/agent-session-wire/host/structured-agent-session-host'
import type { OrcaRuntimeService } from '../../orca-runtime'

/** Automatic close requires a background chat with no teammate tab or draft to retire. */
export function isHeldInChatTab(
  store: Pick<StructuredAgentSessionHost['deps']['store'], 'isSessionInBackground'>,
  sessionId: string,
  runtime?: Pick<OrcaRuntimeService, 'chatTabPeople'>,
  teammateTabs?: ReadonlySet<string>
): boolean {
  return (
    !store.isSessionInBackground(sessionId) ||
    (teammateTabs
      ? teammateTabs.has(sessionId)
      : (runtime?.chatTabPeople(sessionId).some((person) => person !== 'owner') ?? false))
  )
}
