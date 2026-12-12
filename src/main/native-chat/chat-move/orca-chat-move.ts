// Move chat: the user puts a closed chat in another project on the same host. Its whole /clear
// lineage moves in one store commit; the agent's own transcript stays, since it resumes by id.
import { isBotGroupMemberSession } from '../../../shared/bots/bot-group'
import { isFloatingWorkspaceId } from '../../../shared/workspace/identity/floating-workspace-worktree'
import type {
  OrcaChatMoveRefusal,
  OrcaChatMoveResult
} from '../../../shared/agent-session/chat-move/orca-chat-move'
import { botOfSession } from '../../bots/bot-session-tabs'
import type { OrcaRuntimeService } from '../../runtime/orca-runtime'
import { getStructuredAgentSessionHost } from '../agent-session-wire/host/structured-agent-session-registry'
import { chatLineage, inLanes, ownsOpenDispatch } from '../chat-deletion/orca-chat-delete'
import { agentSessionLeaseIsReleased } from '../../../shared/agent-session/lifecycle/leases/agent-session-lease-adjudication'
import { keptProviderRelay } from '../../provider-relay/app-provider-relays'
import { providerRelayPlacedRun } from '../../provider-relay/provider-relay-placed-records'

const refused = (reason: OrcaChatMoveRefusal): OrcaChatMoveResult => ({
  outcome: 'refused',
  reason
})

/** Moves the chat `sessionId` belongs to into the workspace `worktreeSelector` names. */
export async function moveOrcaChat(
  runtime: OrcaRuntimeService,
  sessionId: string,
  worktreeSelector: string
): Promise<OrcaChatMoveResult> {
  await runtime.ensureStructuredAgentSessionHost()
  const host = getStructuredAgentSessionHost()
  if (!host || host.deps.store.readOnly) {
    return refused('unavailable')
  }
  const chat = chatLineage(host, sessionId)
  if (!chat) {
    return refused('not-found')
  }
  // A group room and a managed agent's Home are found by where they live.
  if (chat.records.some((record) => isBotGroupMemberSession(record.sessionId))) {
    return refused('group')
  }
  const home = botOfSession(runtime.bots, chat.root)?.chatSessionId
  if (chat.records.some((record) => record.sessionId === home)) {
    return refused('home')
  }
  const target = await runtime.parts.chatHost.structuredSessionLocations.resolve(worktreeSelector)
  if (isFloatingWorkspaceId(target.workspaceId)) {
    return refused('floating')
  }
  if (
    chat.records.some(
      ({ location }) =>
        location.executionHostId !== target.executionHostId ||
        location.wslDistro !== target.wslDistro
    )
  ) {
    return refused('other-host')
  }
  const sessionIds = chat.records.map((record) => record.sessionId)
  return inLanes(host, sessionIds, async (): Promise<OrcaChatMoveResult> => {
    // A running chat's process and tab stay in the old folder; the user closes it first.
    if (
      sessionIds.some(
        (id) =>
          host.hasSession(id) ||
          host.isSessionTabVisible(id) ||
          runtime.chatTabPeople(id).length > 1
      )
    ) {
      return refused('open')
    }
    const current = sessionIds.flatMap((id) => host.deps.store.getRecord(id) ?? [])
    // A held lease or a kept run is an agent still alive somewhere, in the old folder.
    if (
      current.some(
        (record) =>
          !agentSessionLeaseIsReleased(record.lease) ||
          providerRelayPlacedRun(record) !== null ||
          keptProviderRelay(record.sessionId) !== undefined
      )
    ) {
      return refused('open')
    }
    if (ownsOpenDispatch(host, current)) {
      return refused('workers')
    }
    const fromWorkspaceIds = new Set(
      current
        .map((record) => record.location.workspaceId)
        .filter((workspaceId) => workspaceId !== target.workspaceId)
    )
    if (fromWorkspaceIds.size === 0) {
      return { outcome: 'unchanged', workspaceId: target.workspaceId }
    }
    const chatMove = { sessionIds, at: Date.now() }
    const moved = await host.deps.store.rekeyWorkspaceLocations(
      [...fromWorkspaceIds].map((fromWorkspaceId) => ({
        fromWorkspaceId,
        toWorkspaceId: target.workspaceId,
        toWorkspaceKind: target.workspaceKind,
        executionHostId: target.executionHostId,
        toWslDistro: target.wslDistro,
        chatMove
      }))
    )
    if (moved.length > 0) {
      // Lists and phones read the status feed, which still files the chat under the old workspace.
      host.tabs.rekeyWorkspaceLocations(moved)
    }
    return { outcome: 'moved', workspaceId: target.workspaceId, sessionIds: moved }
  })
}
