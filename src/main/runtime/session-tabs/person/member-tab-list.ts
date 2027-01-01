import type { RuntimeMobileSessionTabsResult } from '#shared/remote-runtime/session-graph/runtime-session-contracts'
import { parsePersonWorkspaceKey } from '#shared/workspace/identity/person-workspace-key'
import { botShareSeesChat } from '../../../bots/team-share/bot-share-chats'
import { isTeammateViewDevice } from '../../../bots/team-share/teammate-view-caller'
import { projectWithoutClosedClientSessionTabs } from '../../client/navigation/client-session-tab-closed-selection'
import type { OrcaRuntimeService } from '../../orca-runtime'

/** A Member's own list as their devices read it: without the chats they may not see, which someone
 *  viewing their workspace opened there, or they did while they saw them all. The tabs stay. */
export function withoutUnseenChats(
  runtime: OrcaRuntimeService,
  frame: RuntimeMobileSessionTabsResult,
  client: string | undefined
): RuntimeMobileSessionTabsResult {
  const person = parsePersonWorkspaceKey(frame.worktree)
  if (
    !person ||
    !client ||
    isTeammateViewDevice(client) ||
    runtime.parts.bots.records.shareRoles.accessOf(person) !== 'member'
  ) {
    return frame
  }
  const { botId, accountId } = person
  const scope = { kind: 'bot-share', botId, accountId, member: true } as const
  const unseen = frame.tabs.flatMap((tab) =>
    tab.type === 'agent-session' && !botShareSeesChat(runtime, scope, tab.sessionId) ? [tab.id] : []
  )
  return projectWithoutClosedClientSessionTabs(frame, new Set(unseen)).snapshot
}
