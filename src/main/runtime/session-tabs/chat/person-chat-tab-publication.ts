import type { TabPerson } from '../../../bots/team-share/teammate-rules'
import type { PersonChatTabs } from '../person/person-chat-tabs'
import type { StructuredSessionTabPublicationInput } from './structured-session-tab-publication'

export type PersonChatTabPublication = StructuredSessionTabPublicationInput & { person: TabPerson }

/** The chat tab write (reveal, create, Fork, publish) for the person it names: true when that is a
 *  teammate's own workspace, which then holds the tab; false leaves it to the host's list. */
export function publishPersonChatTab(
  personChatTabs: PersonChatTabs,
  input: PersonChatTabPublication,
  hostTabOf: (sessionId: string) => { worktreeId: string; tabId: string } | null
): boolean {
  const list = personChatTabs.listOf(input.person, input.workspaceId)
  if (!list) {
    return false
  }
  input.workspaceAuthority?.check()
  const saving = personChatTabs.open(list, {
    sessionId: input.sessionId,
    agent: input.agent,
    activate: input.activate,
    ...(input.notify === false ? { notify: false } : {}),
    ...(input.placement ? { placement: input.placement } : {})
  })
  input.workspaceAuthority?.saving(saving)
  input.workspaceAuthority?.committed()
  input.capture?.({
    tableId: null,
    personList: list,
    presentation: { raw: hostTabOf(input.sessionId), saved: [] }
  })
  return true
}
