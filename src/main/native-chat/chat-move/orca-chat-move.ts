// Move chat: a chat's whole /clear lineage moves to another project in one store commit; its transcript stays.
import { isBotGroupMemberSession } from '../../../shared/bots/bot-group'
import { isFloatingWorkspaceId } from '../../../shared/workspace/identity/floating-workspace-worktree'
import type {
  OrcaChatMoveRefusal,
  OrcaChatMoveResult
} from '../../../shared/agent-session/chat-move/orca-chat-move'
import { botOfSession } from '../../bots/bot-session-tabs'
import type { OrcaRuntimeService } from '../../runtime/orca-runtime'
import { getStructuredAgentSessionHost } from '../agent-session-wire/host/structured-agent-session-registry'
import type { AgentSessionRecord } from '../../../shared/agent-session/lifecycle/agent-session-record'
import {
  type ChatHost,
  chatLineage,
  inLanes,
  ownsOpenDispatch,
  stopChat,
  STOP_ATTEMPTS
} from '../chat-deletion/orca-chat-delete'
import { unsettledQueuedMessages } from '../agent-session-wire/delivery/structured-agent-session-queued-stop'
import { agentSessionLeaseIsReleased } from '../../../shared/agent-session/lifecycle/leases/agent-session-lease-adjudication'
import {
  keptProviderRelay,
  providerRelayRunLiveness
} from '../../provider-relay/app-provider-relays'
import { inDestinationLifecycleOrder } from './chat-move-destination-order'

const MOVABLE_PROVIDERS: ReadonlySet<string> = new Set(['claude', 'codex'])

// Matches rewind: wait briefly for a kept run to answer before calling it gone.
const KEPT_AGENT_WAIT_MS = 1_500

export type MoveChatOptions = {
  /** Stop an idle open chat to move it; a chat that works or has queued messages is refused 'busy'. */
  closeOpen?: boolean
}

const refused = (reason: OrcaChatMoveRefusal, closed?: true): OrcaChatMoveResult => ({
  outcome: 'refused',
  reason,
  ...(closed ? { closed } : {})
})

/** Moves the chat `sessionId` belongs to into the workspace `worktreeSelector` names. */
export async function moveOrcaChat(
  runtime: OrcaRuntimeService,
  sessionId: string,
  worktreeSelector: string,
  options: MoveChatOptions = {}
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
  const target = await runtime.resolveChatMoveLocation(worktreeSelector)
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
  const closeOpen = options.closeOpen === true
  // Already filed there: don't close a tab for nothing.
  if (
    closeOpen &&
    chat.records.every((record) => record.location.workspaceId === target.workspaceId)
  ) {
    return { outcome: 'unchanged', workspaceId: target.workspaceId }
  }
  // The stop is the last step that can lose the user's tab, so every refusal that can be known first comes first.
  if (closeOpen) {
    if (ownsOpenDispatch(host, chat.records)) {
      return refused('workers')
    }
    if (sessionIds.some((id) => runtime.chatTabPeople(id).length > 1)) {
      return refused('open')
    }
    // A tab whose session isn't loaded can't be proven idle, so nothing is stopped.
    if (sessionIds.some((id) => host.isSessionTabVisible(id) && !host.hasSession(id))) {
      return refused('not-loaded')
    }
  }
  const wasOpen = sessionIds.some((id) => host.hasSession(id) || host.isSessionTabVisible(id))
  // A refusal after the stop says so, so the caller can put the chat's tab back.
  const refusedAfterStop = (reason: OrcaChatMoveRefusal): OrcaChatMoveResult =>
    refused(
      reason,
      wasOpen && !sessionIds.some((id) => host.hasSession(id) || host.isSessionTabVisible(id))
        ? true
        : undefined
    )
  for (let attempt = 0; attempt < (closeOpen ? STOP_ATTEMPTS : 1); attempt++) {
    if (closeOpen) {
      const stopped = await stopIdleChat(runtime, host, chat.records)
      if (stopped !== 'stopped') {
        return refusedAfterStop(stopped)
      }
    }
    const result = await inLanes(host, sessionIds, () =>
      moveInLanes(runtime, host, { sessionId, sessionIds, target, worktreeSelector, closeOpen })
    )
    // A send that reopened the chat between its stop and the commit is stopped again.
    if (result === 'reopened') {
      continue
    }
    return result.outcome === 'refused' ? refusedAfterStop(result.reason) : result
  }
  return refusedAfterStop('open')
}

/** Stops the open sessions of an idle chat. 'busy': a reply runs or messages wait to be sent. */
async function stopIdleChat(
  runtime: OrcaRuntimeService,
  host: ChatHost,
  records: readonly AgentSessionRecord[]
): Promise<'stopped' | 'busy' | 'starting' | 'unavailable'> {
  for (const { sessionId } of records) {
    if (
      host.hasSession(sessionId) &&
      (await unsettledQueuedMessages((await host.conversation(sessionId)).journal)).length > 0
    ) {
      return 'busy'
    }
  }
  const atRest = await chatIsAtRest(host, records)
  let refusal: 'busy' | 'starting' | null = null
  const stopped = await stopChat(runtime, host, records, {
    // The lane's own read of the turn, so a reply that starts as the close begins is not cut.
    admitClose: (work) => {
      // 'busy' is a turn, delivery work, a start in flight or queued input; 'unknown' is none of
      // those, so it admits only when the chat is proven at rest: no agent alive, only its tab.
      if (
        work.state === 'idle' ||
        (work.state === 'unknown' && atRest && work.pendingIngress !== true)
      ) {
        return true
      }
      refusal = work.state === 'busy' ? 'busy' : 'starting'
      return false
    }
  })
  if (stopped) {
    return 'stopped'
  }
  return refusal ?? 'unavailable'
}

/** No agent process is alive for any session of the chat, so closing it stops nothing. */
async function chatIsAtRest(
  host: ChatHost,
  records: readonly AgentSessionRecord[]
): Promise<boolean> {
  for (const record of records) {
    const claim = host.deps.store.getConversation(record.sessionId)?.ownerObservation.claimStatus
    if (
      !agentSessionLeaseIsReleased(record.lease) ||
      claim !== 'released' ||
      keptProviderRelay(record.sessionId) !== undefined ||
      (await providerRelayRunLiveness(record, { waitMs: KEPT_AGENT_WAIT_MS, observe: true })) !==
        'gone'
    ) {
      return false
    }
  }
  return true
}

async function moveInLanes(
  runtime: OrcaRuntimeService,
  host: ChatHost,
  chat: {
    sessionId: string
    sessionIds: readonly string[]
    target: Awaited<ReturnType<OrcaRuntimeService['resolveChatMoveLocation']>>
    worktreeSelector: string
    closeOpen: boolean
  }
): Promise<OrcaChatMoveResult | 'reopened'> {
  const { sessionId, sessionIds, target, worktreeSelector, closeOpen } = chat
  // Without `closeOpen` a running chat's process and tab stay in the old folder.
  const stillOpen = (): OrcaChatMoveResult | 'reopened' =>
    closeOpen ? 'reopened' : refused('open')
  if (sessionIds.some((id) => runtime.chatTabPeople(id).length > 1)) {
    return refused('open')
  }
  if (sessionIds.some((id) => host.hasSession(id) || host.isSessionTabVisible(id))) {
    return stillOpen()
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
    return stillOpen()
  }
  for (const record of current) {
    const liveness = await providerRelayRunLiveness(record, {
      waitMs: KEPT_AGENT_WAIT_MS,
      observe: true
    })
    if (liveness !== 'gone') {
      return stillOpen()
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
      const still = await runtime.resolveChatMoveLocation(worktreeSelector).catch(() => null)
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
}
