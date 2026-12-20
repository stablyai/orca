import type { StructuredAgentSessionHost } from '../../../native-chat/agent-session-wire/host/structured-agent-session-host'
import type { TabPerson } from '../../../bots/team-share/teammate-rules'
import type { OrcaRuntimeService } from '../../orca-runtime'

type CloseTargetRuntime = Pick<OrcaRuntimeService, 'chatTabPersonOf' | 'chatTabPeople'> &
  Partial<Pick<OrcaRuntimeService, 'teammateListsChat'>>

/** A missing teammate hold falls back to the captured host tab; an existing hold stays independent. */
export function structuredSessionCloseTargetPeople(
  host: StructuredAgentSessionHost,
  runtime: CloseTargetRuntime,
  sessionId: string,
  chatGone: true | undefined
): readonly TabPerson[] {
  if (chatGone) {
    return runtime.chatTabPeople(sessionId)
  }
  const person = runtime.chatTabPersonOf(sessionId)
  if (person === 'owner') {
    return [person]
  }
  if (person === 'no-one') {
    return runtime.chatTabPeople(sessionId)
  }
  const workspaceId = host.deps.store.getRecord(sessionId)?.location.workspaceId
  return workspaceId && runtime.teammateListsChat?.(sessionId, workspaceId) === true
    ? [person]
    : ['owner']
}
