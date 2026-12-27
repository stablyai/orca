// Move chat: the user puts a closed chat in another project on the same host. Its whole /clear
// lineage moves in one store commit; the agent's own transcript stays, since it resumes by id.
import { isBotGroupMemberSession } from '#shared/bots/groups/bot-group'
import { isFloatingWorkspaceId } from '#shared/workspace/identity/floating-workspace-worktree'
import type {
  OrcaChatMoveRefusal,
  OrcaChatMoveResult
} from '#shared/agent-session/chat-move/orca-chat-move'
import { botOfSession } from '../../bots/chats/bot-session-tabs'
import type { OrcaRuntimeService } from '../../runtime/orca-runtime'
import { getStructuredAgentSessionHost } from '../agent-session-wire/host/structured-agent-session-registry'
import { chatLineage, inLanes, ownsOpenDispatch } from '../chat-deletion/orca-chat-delete'
import { agentSessionLeaseIsReleased } from '#shared/agent-session/lifecycle/leases/agent-session-lease-adjudication'
import {
  keptProviderRelay,
  providerRelayRunLiveness
} from '../../provider-relay/app-provider-relays'
import { inDestinationLifecycleOrder } from './chat-move-destination-order'

const MOVABLE_PROVIDERS: ReadonlySet<string> = new Set(['claude', 'codex'])

// Matches rewind: wait briefly for a kept run to answer before calling it gone.
const KEPT_AGENT_WAIT_MS = 1_500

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
  // Only Claude and Codex resume by id from another folder; Hermes reopens in its old one.
  if (chat.records.some((record) => !MOVABLE_PROVIDERS.has(record.provider))) {
    return refused('unsupported')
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
          host.tabs.isSessionTabVisible(id) ||
          runtime.chatTabPeople(id).length > 1
      )
    ) {
      return refused('open')
    }
    const current = sessionIds.flatMap((id) => host.deps.store.getRecord(id) ?? [])
    // A /clear since the first read added a session the lanes don't hold: retry, don't half-move.
    const again = chatLineage(host, sessionId)
    if (
      !again ||
      again.records.length !== sessionIds.length ||
      again.records.some((record) => !sessionIds.includes(record.sessionId))
    ) {
      return refused('unavailable')
    }
    // A held lease or a kept run is an agent still alive somewhere, in the old folder.
    if (
      current.some(
        (record) =>
          !agentSessionLeaseIsReleased(record.lease) ||
          keptProviderRelay(record.sessionId) !== undefined
      )
    ) {
      return refused('open')
    }
    for (const record of current) {
      const liveness = await providerRelayRunLiveness(record, {
        waitMs: KEPT_AGENT_WAIT_MS,
        observe: true
      })
      if (liveness !== 'gone') {
        return refused('open')
      }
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
    const committed = await inDestinationLifecycleOrder(
      runtime.workspaceLifecycle,
      target,
      async (): Promise<OrcaChatMoveResult> => {
        // A destination removed while the checks above awaited must not receive the chat.
        const still = await runtime.parts.chatHost.structuredSessionLocations
          .resolve(worktreeSelector)
          .catch(() => null)
        if (still?.workspaceId !== target.workspaceId) {
          return refused('unavailable')
        }
        // A distro preference changed during the awaits keeps the workspace id but breaks the same-host rule.
        if (
          still.executionHostId !== target.executionHostId ||
          still.wslDistro !== target.wslDistro
        ) {
          return refused('other-host')
        }
        const chatMove = { sessionIds, at: Date.now() }
        const moved = await host.deps.store.rekeyWorkspaceLocations(
          [...fromWorkspaceIds].map((fromWorkspaceId) => ({
            fromWorkspaceId,
            toWorkspaceId: target.workspaceId,
            toWorkspaceKind: still.workspaceKind,
            executionHostId: still.executionHostId,
            toWslDistro: still.wslDistro,
            chatMove
          }))
        )
        // An orphan restore that rekeyed the source during the awaits leaves nothing to move.
        if (moved.length === 0) {
          return refused('unavailable')
        }
        // Lists and phones read the status feed, which still files the chat under the old workspace.
        host.tabs.rekeyWorkspaceLocations(moved)
        return { outcome: 'moved', workspaceId: target.workspaceId, sessionIds: moved }
      }
    )
    return committed ?? refused('unavailable')
  })
}
