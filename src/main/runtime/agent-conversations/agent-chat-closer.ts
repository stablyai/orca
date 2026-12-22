import {
  chatCloseFenceRevoked,
  holdChatCloseFence
} from '../agent-session/agent-session-publication-fence'
import type { ChatCloseSkipReason } from '../../../shared/agent-conversations/agent-chat-close-result'
import type { OrcaSessionId } from '../../../shared/agent-session/identity/orca-session-address'
import { isOrcaSessionId } from '../../../shared/agent-session/identity/orca-session-address'
import {
  chatPaneKey,
  structuredAgentSessionTabId
} from '../../../shared/agent-session/view/chat-pane-address'
import {
  isReopenedChatTabId,
  structuredAgentSessionHostTabId
} from '../../../shared/agent-session/view/structured-agent-session-host-tab-id'
import { LOCAL_EXECUTION_HOST_ID } from '../../../shared/execution-host/execution-host'
import { worktreeIdsEqual } from '../../../shared/worktree/id'
import { agentHookServer } from '../../agent-hooks/server/agent-hook-server'
import { botOfToken } from '../../bots/bot-of-caller'
import { botOfSession } from '../../bots/bot-session-tabs'
import { getStructuredAgentSessionHost } from '../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import {
  captureStructuredSessionSurface,
  retireCapturedStructuredSessionSurface,
  type StructuredSessionSurface
} from '../agent-session/lifecycle/structured-agent-session-close'
import type { AgentSessionTabVisibilityOptions } from '../agent-session/records/agent-session-tab-visibility'
import { createCanonicalOrcaSessionResolver } from '../orchestration/addressing/session-lineage/canonical-orca-session-id'
import {
  clearedInto,
  conversationRecordReader,
  resolveLineageRunningSession
} from '../orchestration/addressing/session-lineage/structured-session-lineage'
import { InvalidArgumentError, type RpcContext } from '../rpc/core'
import { chatCloseOwnership } from './chat-close-ownership'

export type Caller = { callerSessionId?: OrcaSessionId; botToken?: string; probe?: boolean }
export type Expectation = { expectPane?: string; expectUpdatedAt?: number; before?: number }
type Candidate = {
  surface: StructuredSessionSurface
  expected: NonNullable<AgentSessionTabVisibilityOptions['expected']>
  activityAt: number
  background: boolean
  protection: () => ChatCloseSkipReason | null
  /** What guards the chat, as read at inspection; any later difference means something wrote since. */
  revision: () => string
  readonly revisionAtInspection: string
  tabIds: readonly string[]
}
type Inspection = Candidate | { paneId: string | null; reason: ChatCloseSkipReason }

export function chatCloser(
  { runtime, pairedDeviceId }: RpcContext,
  caller: Caller,
  requireBot: boolean
) {
  if (pairedDeviceId !== undefined && (requireBot || caller.callerSessionId || caller.botToken)) {
    throw new InvalidArgumentError('Run this command on the calling chat’s host.')
  }
  const host = getStructuredAgentSessionHost()
  const sessionId = caller.callerSessionId
  const sessionBot = sessionId ? botOfSession(runtime.bots, sessionId, host) : null
  const identity = botOfToken(runtime, caller.botToken, pairedDeviceId)
  if (
    identity.kind === 'ended' ||
    (identity.kind === 'bot' ? sessionBot?.id !== identity.bot.id : requireBot || sessionBot)
  ) {
    throw new InvalidArgumentError('Run this command from an authenticated bot chat on this host.')
  }
  const store = host?.deps.store
  const records = store ? conversationRecordReader(store) : null
  const rootOf = createCanonicalOrcaSessionResolver(records)
  const callerRoot = sessionId ? rootOf(sessionId) : null
  const botId = identity.kind === 'bot' ? identity.bot.id : null
  const botStillOwnsCaller = () => {
    if (!botId) {
      return true
    }
    const current = botOfToken(runtime, caller.botToken, pairedDeviceId)
    return (
      current.kind === 'bot' &&
      current.bot.id === botId &&
      sessionId &&
      botOfSession(runtime.bots, sessionId, host)?.id === botId
    )
  }

  const inspect = (id: OrcaSessionId, expectation: Expectation): Inspection => {
    const paneId = host?.getSessionTabId(id) ?? null
    const skip = (reason: ChatCloseSkipReason) => ({ paneId, reason })
    if (!paneId) {
      return skip('already_closed')
    }
    if (!host || getStructuredAgentSessionHost() !== host || !store || !botStillOwnsCaller()) {
      return skip('unverified')
    }
    const root = rootOf(id)
    if (root === callerRoot) {
      return skip('caller')
    }
    if (
      runtime.bots
        .list()
        .some(
          ({ chatSessionId }) =>
            chatSessionId && isOrcaSessionId(chatSessionId) && rootOf(chatSessionId) === root
        )
    ) {
      return skip('home')
    }
    const record = store.getConversation(id)
    if (
      !record ||
      record.location.executionHostId !== LOCAL_EXECUTION_HOST_ID ||
      store.isSessionUnreadable(id)
    ) {
      return skip('unverified')
    }
    if (
      clearedInto(record) !== null ||
      (root !== id &&
        resolveLineageRunningSession(records, root).lineage.some(
          (member) => member !== id && host.getSessionTabId(member)
        ))
    ) {
      return skip('ambiguous_pane')
    }
    if (expectation.expectPane !== undefined && expectation.expectPane !== paneId) {
      return skip('changed')
    }
    const { workspaceId } = record.location
    const surface = captureStructuredSessionSurface(host, id, runtime)
    const presentation = surface?.presentation
    const ids = new Set([
      paneId,
      structuredAgentSessionHostTabId(id),
      structuredAgentSessionTabId(id)
    ])
    if (
      !surface ||
      !presentation ||
      presentation.saved.length > 1 ||
      [presentation.raw, ...presentation.saved].some(
        (tab) => tab && (!worktreeIdsEqual(tab.worktreeId, workspaceId) || !ids.has(tab.tabId))
      )
    ) {
      return skip('ambiguous_pane')
    }
    const ownership = chatCloseOwnership(runtime, host, root, record, botId)
    if (ownership !== 'bot_chat' && ownership !== 'worker') {
      return skip(ownership)
    }
    // A teammate's chat rests in their own list; in the host's list only the owner can have opened it.
    if (runtime.chatTabPersonOf(id) !== 'owner') {
      return skip('user_opened')
    }
    const background = ownership === 'bot_chat'
    if (!background && isReopenedChatTabId(paneId)) {
      return skip('user_opened')
    }
    const protection = runtime.readChatCloseProtection(id, workspaceId, ids)
    if (protection) {
      return skip(protection)
    }
    const statuses = agentHookServer.getPublicStatusSnapshotForPane(chatPaneKey(id))
    const [status] = statuses
    if (
      statuses.length !== 1 ||
      !status?.structuredHost ||
      !worktreeIdsEqual(status.worktreeId ?? '', workspaceId)
    ) {
      return skip('unverified')
    }
    if (status.state !== 'done' || record.lastTurn?.state !== 'settled') {
      return skip('not_done')
    }
    if (
      host.agentRunning(id) ||
      host.reads.startWindingDown(id) ||
      record.ownerObservation.claimStatus !== 'released' ||
      record.ownerObservation.ownerProcess !== null ||
      record.ownerObservation.reservedSpawnToken !== null ||
      record.ownerObservation.unreconciled
    ) {
      return skip('provider_running')
    }
    const activityAt = status.evidenceObservedAt ?? status.receivedAt
    if (expectation.expectUpdatedAt !== undefined && activityAt !== expectation.expectUpdatedAt) {
      return skip('changed')
    }
    if (expectation.before !== undefined && activityAt >= expectation.before) {
      return skip('too_recent')
    }
    return {
      surface,
      protection: () => runtime.readChatCloseProtection(id, workspaceId, ids),
      revision: () => runtime.readChatCloseRevision(id, workspaceId),
      revisionAtInspection: runtime.readChatCloseRevision(id, workspaceId),
      tabIds: [...ids],
      expected: {
        tabId: paneId,
        workspaceId,
        updatedAt: record.updatedAt,
        runtimeFence: record.currentFence
      },
      activityAt,
      background
    }
  }

  const draftSkip = async (
    id: OrcaSessionId,
    candidate: Candidate
  ): Promise<ChatCloseSkipReason | null> => {
    const verdict = await runtime.probeChatCloseDraft(id, candidate.tabIds)
    return verdict === 'clean' ? null : verdict === 'draft' ? 'draft' : 'unverified'
  }

  const close = async (id: OrcaSessionId, candidate: Candidate, before?: number) => {
    if (!host) {
      return 'changed'
    }
    const { expected } = candidate
    const draft = await draftSkip(id, candidate)
    if (draft) {
      return draft
    }
    const admissions = store?.admittedSendCount(id)
    // Held before admission reads the guards, so a pick after that read revokes the write itself.
    const fence = holdChatCloseFence()
    const result = await retireCapturedStructuredSessionSurface(
      host,
      id,
      candidate.surface,
      runtime,
      candidate.background,
      false,
      {
        expected,
        writerFence: fence.fence,
        // Guards are read after the window's answer, so a selection that landed while it was pending is seen.
        reprotect: async () => {
          const draft = await draftSkip(id, candidate)
          return (
            draft !== null ||
            candidate.protection() !== null ||
            candidate.revision() !== candidate.revisionAtInspection
          )
        },
        admit: () => {
          const now = inspect(id, {
            expectPane: expected.tabId,
            expectUpdatedAt: candidate.activityAt,
            before
          })
          const oldPresentation = candidate.surface.presentation
          const newPresentation = 'expected' in now ? now.surface.presentation : null
          return (
            'expected' in now &&
            now.background === candidate.background &&
            now.revisionAtInspection === candidate.revisionAtInspection &&
            newPresentation?.raw?.tabId === oldPresentation?.raw?.tabId &&
            newPresentation?.saved[0]?.tabId === oldPresentation?.saved[0]?.tabId &&
            now.expected.updatedAt === expected.updatedAt &&
            now.expected.workspaceId === expected.workspaceId &&
            now.expected.runtimeFence === expected.runtimeFence &&
            store?.admittedSendCount(id) === admissions
          )
        }
      }
    ).finally(fence.release)
    // A revoked fence is the writer refusing the hide because a pick, focus or pin won: nothing failed.
    if (result.committed) {
      return 'closed'
    }
    if (result.error === undefined || chatCloseFenceRevoked(fence.fence)) {
      return 'changed'
    }
    // The tab may stay hidden after a failed restore; its session and transcript are intact.
    host.deps.logger.warn('closing a chat tab failed', {
      scope: 'tab-close',
      sessionId: id,
      error: result.error
    })
    return 'close_failed'
  }

  return {
    inspect,
    close,
    draftSkip,
    visibleIds: () => store?.listVisibleSessionIds().filter(isOrcaSessionId) ?? [],
    resolve: (id: OrcaSessionId) => {
      const current = resolveLineageRunningSession(records, id)
      return current.kind === 'here' && isOrcaSessionId(current.sessionId) ? current.sessionId : id
    }
  }
}
