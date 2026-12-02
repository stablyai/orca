import type {
  AgentCloseResult,
  BotChatCloseResult,
  ChatCloseSkipReason
} from '../../../shared/agent-conversations/agent-chat-close-result'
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
import { agentHookServer } from '../../agent-hooks/server/agent-hook-server'
import { botOfToken } from '../../bots/bot-of-caller'
import { botOfSession } from '../../bots/bot-session-tabs'
import { getStructuredAgentSessionHost } from '../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import {
  captureStructuredSessionSurface,
  retireCapturedStructuredSessionSurface,
  type StructuredSessionSurface
} from '../agent-session/lifecycle/structured-agent-session-close'
import type { AgentSessionTabVisibilityOptions } from '../agent-session/records/agent-session-tab-table'
import { createCanonicalOrcaSessionResolver } from '../orchestration/addressing/session-lineage/canonical-orca-session-id'
import {
  clearedInto,
  conversationRecordReader,
  resolveLineageRunningSession
} from '../orchestration/addressing/session-lineage/structured-session-lineage'
import { InvalidArgumentError, type RpcContext } from '../rpc/core'
import { chatCloseOwnership } from './chat-close-ownership'

type Caller = { callerSessionId?: OrcaSessionId; botToken?: string; probe?: boolean }
type Expectation = { expectPane?: string; expectUpdatedAt?: number; before?: number }
type Candidate = {
  surface: StructuredSessionSurface
  expected: NonNullable<AgentSessionTabVisibilityOptions['expected']>
  activityAt: number
  background: boolean
  protection: () => ChatCloseSkipReason | null
}
type Inspection = Candidate | { paneId: string | null; reason: ChatCloseSkipReason }

function chatCloser({ runtime, pairedDeviceId }: RpcContext, caller: Caller, requireBot: boolean) {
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
        (tab) => tab && (tab.worktreeId !== workspaceId || !ids.has(tab.tabId))
      )
    ) {
      return skip('ambiguous_pane')
    }
    const ownership = chatCloseOwnership(runtime, host, root, record, botId)
    if (ownership !== 'bot_chat' && ownership !== 'worker') {
      return skip(ownership)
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
    if (statuses.length !== 1 || !status?.structuredHost || status.worktreeId !== workspaceId) {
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

  const close = async (id: OrcaSessionId, candidate: Candidate, before?: number) => {
    if (!host) {
      return 'changed'
    }
    const { expected } = candidate
    const admissions = store?.admittedSendCount(id)
    const result = await retireCapturedStructuredSessionSurface(
      host,
      id,
      candidate.surface,
      runtime,
      candidate.background,
      {
        expected,
        reprotect: () => candidate.protection() !== null,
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
            newPresentation?.raw?.tabId === oldPresentation?.raw?.tabId &&
            newPresentation?.saved[0]?.tabId === oldPresentation?.saved[0]?.tabId &&
            now.expected.updatedAt === expected.updatedAt &&
            now.expected.workspaceId === expected.workspaceId &&
            now.expected.runtimeFence === expected.runtimeFence &&
            store?.admittedSendCount(id) === admissions
          )
        }
      }
    )
    return result.committed ? 'closed' : result.error === undefined ? 'changed' : 'close_failed'
  }

  return {
    inspect,
    close,
    visibleIds: () => store?.listVisibleSessionIds().filter(isOrcaSessionId) ?? [],
    resolve: (id: OrcaSessionId) => {
      const current = resolveLineageRunningSession(records, id)
      return current.kind === 'here' && isOrcaSessionId(current.sessionId) ? current.sessionId : id
    }
  }
}

export async function closeFinishedAgentChats(
  context: RpcContext,
  params: Caller & { olderThanMs: number }
): Promise<AgentCloseResult> {
  const closer = chatCloser(context, params, false)
  const before = Date.now() - params.olderThanMs
  const result: AgentCloseResult = { candidates: 0, closed: 0, skipped: 0, skippedByReason: {} }
  for (const id of closer.visibleIds()) {
    const current = closer.inspect(id, { before })
    if ('reason' in current) {
      result.skipped++
      result.skippedByReason[current.reason] = (result.skippedByReason[current.reason] ?? 0) + 1
      continue
    }
    result.candidates++
    if (!params.probe) {
      const reason = await closer.close(id, current, before)
      if (reason === 'closed') {
        result.closed++
      } else {
        result.skipped++
        result.skippedByReason[reason] = (result.skippedByReason[reason] ?? 0) + 1
      }
    }
  }
  return result
}

export async function closeFinishedBotChat(
  context: RpcContext,
  params: Caller & Expectation & { sessionId: OrcaSessionId }
): Promise<BotChatCloseResult> {
  const closer = chatCloser(context, params, true)
  const id = closer.resolve(params.sessionId)
  const current = closer.inspect(id, params)
  const sessionId = params.sessionId
  if ('reason' in current) {
    return { sessionId, ...current }
  }
  return {
    sessionId,
    paneId: current.expected.tabId,
    reason: params.probe ? 'candidate' : await closer.close(id, current)
  }
}
