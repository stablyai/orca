// Read-only admission checks for explicitly closing an idle owner side chat bound to a connector.
import type { OrcaSessionId } from '#shared/agent-session/identity/orca-session-address'
import type { Bot } from '#shared/bot-types'
import type { ExternalConversationLink } from '#shared/connectors/external-conversation-link'
import { structuredAgentSessionAwaitsAnswer } from '#shared/agent-session/view/structured-agent-session-async-questions'
import type { OutboxSessionWritePin } from '../native-chat/agent-session-journal/connector-replies/journal-sql-connector-replies'
import type { StructuredAgentSessionHost } from '../native-chat/agent-session-wire/host/structured-agent-session-host'
import { getStructuredAgentSessionHost } from '../native-chat/agent-session-wire/host/structured-agent-session-registry'
import { readStructuredAgentSessionDetachedJobs } from '../native-chat/agent-session-wire/termination/structured-agent-session-detached-jobs'
import type { OrcaRuntimeService } from '../runtime/orca-runtime'
import {
  inspectPhysicalLinksForClose,
  isSameBotSideThreadLink,
  type PhysicalLinkMatch
} from './connector-chat-close-links'
import type { ConversationChat } from './external-conversation-chat'
import type { ConversationChainPin } from './external-conversation-chain'
import {
  pinConversationLinkWrite,
  type ConversationLinkWritePin,
  type ExternalConversationLinkStore
} from './external-conversation-links'
import { readChatResumeStateForClose } from './external-conversation-resume'
import type { ExternalConversationSeam } from './external-conversation-seam'
import { hasPendingLocalReplyQueueing } from './local-connector-replies'

export type ConnectorCloseReasons = {
  working: string
  unknown: string
  changed: string
  linked: string
  ambiguous: string
}

type CapturedConnectorSnapshot = {
  seam: ExternalConversationSeam
  linkStore: ExternalConversationLinkStore
  match: PhysicalLinkMatch
  botId: string
  worktreeId: string
  agent: ExternalConversationLink['agent']
  agentSwitchFence: number | undefined
  account: string | undefined
  createdAt: number
  linkWritePin: ConversationLinkWritePin
  linkWriteRev: number
  admittedSendCount: number
  lineageRev: object
  currentFence: number
  provider: string
  providerSwitchedAtFence: number | undefined
  reopenedAt: number | undefined
  chainPin: ConversationChainPin
  chainRevision: number
  deliveryGeneration: object | undefined
  deliveryClearCount: number
  outboxWritePin: OutboxSessionWritePin
  outboxWriteRev: number
}

export type ConnectorChatCloseGuard = {
  /** Synchronous read-only validation; call before async checks, after async checks, and inside `admitClose`. */
  checkSync: (liveBot: Bot) => string | null
  /** True once `checkSync` confirmed this chat is a connector-bound side chat under `--allow-connector`. */
  isLinked: () => boolean
  /** Durable async checks (detached jobs, restart recovery, reply outbox rows, resume/pause/stop-cut, async questions). */
  checkDurable: () => Promise<string | null>
  /** Releases pinned chain activity tracking once the close attempt finishes. */
  dispose: () => void
}

function hasPendingLinkFacts(link: ExternalConversationLink): boolean {
  if (
    link.pendingAgentSwitch !== undefined ||
    link.adoptedTurn !== undefined ||
    (link.muted === true && link.leaveLine !== undefined) ||
    (link.mirrorHeld?.length ?? 0) > 0
  ) {
    return true
  }
  return Object.values(link.mirrorPosts ?? {}).some((post) => post.state === 'posting')
}

function isCompleteLinkStore(value: unknown): value is ExternalConversationLinkStore {
  return (
    typeof value === 'object' &&
    value !== null &&
    'getRepos' in value &&
    typeof value.getRepos === 'function' &&
    'getAllWorktreeMeta' in value &&
    typeof value.getAllWorktreeMeta === 'function' &&
    'getFolderWorkspaces' in value &&
    typeof value.getFolderWorkspaces === 'function'
  )
}

function readLinkStoreStrict(
  runtime: Pick<OrcaRuntimeService, 'requireStore'>
): ExternalConversationLinkStore | null {
  if (typeof runtime.requireStore !== 'function') {
    return null
  }
  try {
    const store: unknown = runtime.requireStore()
    return isCompleteLinkStore(store) ? store : null
  } catch {
    return null
  }
}

function sameSnapshot(
  a: CapturedConnectorSnapshot,
  b: Omit<CapturedConnectorSnapshot, 'chainPin' | 'linkWritePin' | 'outboxWritePin'>
): boolean {
  return (
    a.seam === b.seam &&
    a.linkStore === b.linkStore &&
    a.match.rawRef === b.match.rawRef &&
    a.match.link.source === b.match.link.source &&
    a.match.link.externalId === b.match.link.externalId &&
    a.match.link.sessionId === b.match.link.sessionId &&
    a.match.link.paneKey === b.match.link.paneKey &&
    a.botId === b.botId &&
    a.worktreeId === b.worktreeId &&
    a.agent === b.agent &&
    a.agentSwitchFence === b.agentSwitchFence &&
    a.account === b.account &&
    a.createdAt === b.createdAt &&
    a.linkWriteRev === b.linkWriteRev &&
    a.admittedSendCount === b.admittedSendCount &&
    a.lineageRev === b.lineageRev &&
    a.currentFence === b.currentFence &&
    a.provider === b.provider &&
    a.providerSwitchedAtFence === b.providerSwitchedAtFence &&
    a.reopenedAt === b.reopenedAt &&
    a.chainRevision === b.chainRevision &&
    a.deliveryGeneration === b.deliveryGeneration &&
    a.deliveryClearCount === b.deliveryClearCount &&
    a.outboxWriteRev === b.outboxWriteRev
  )
}

function seamHasLinkedSession(
  seam: Partial<ExternalConversationSeam> | null | undefined,
  chatIds: readonly string[]
): boolean {
  return Boolean(seam?.linkForSession && chatIds.some((id) => Boolean(seam.linkForSession?.(id))))
}

function isReadySeam(
  seam: Partial<ExternalConversationSeam> | null | undefined
): seam is ExternalConversationSeam {
  return Boolean(
    seam &&
    typeof seam.captureCloseSnapshot === 'function' &&
    typeof seam.pinCloseActivity === 'function' &&
    seam.signal &&
    !seam.signal.aborted
  )
}

/** Strict read-only check for unanswered async questions (including multi-select/multi-question) without mutating claims. */
async function readUnansweredAsyncQuestionForClose(
  host: StructuredAgentSessionHost,
  sessionId: OrcaSessionId
): Promise<'none' | 'open' | 'unreadable'> {
  if (host.readStatusSummary(sessionId)?.awaitsAnswer) {
    return 'open'
  }
  const conv = host.deps.store.getConversation(sessionId)
  const db = host.deps.journalDatabase
  if (!conv || !db || db.isClosed) {
    return 'unreadable'
  }
  try {
    const point = await db.readers.point({
      sessionId,
      operation: { kind: 'status-state', currentFence: conv.currentFence }
    })
    if (point.kind !== 'status-state') {
      return 'unreadable'
    }
    return structuredAgentSessionAwaitsAnswer(
      point.status.summary.openAsyncQuestion,
      conv.asyncQuestionsSkippedThrough
    )
      ? 'open'
      : 'none'
  } catch {
    return 'unreadable'
  }
}

/** Creates a revisioned, read-only guard for opt-in closing of a connector-bound bot side chat. */
export function createConnectorChatCloseGuard(input: {
  runtime: OrcaRuntimeService
  host: StructuredAgentSessionHost
  sessionId: OrcaSessionId
  chatIds: readonly string[]
  reasons: ConnectorCloseReasons
}): ConnectorChatCloseGuard {
  const { runtime, host, sessionId, chatIds, reasons } = input
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: StructuredAgentSessionHost implements ConversationChat in runtimeChatHost.
  const chat = host as unknown as ConversationChat
  let snapshot: CapturedConnectorSnapshot | null = null
  let initialUnlinked = false

  const checkLiveHostAndOutbox = (paneKey: string): string | null => {
    if (getStructuredAgentSessionHost() !== host) {
      return reasons.changed
    }
    const conv = host.deps.store.getConversation(sessionId)
    if (!conv || conv.ownerObservation.claimStatus === 'conflicted') {
      return reasons.unknown
    }
    if (
      host.reads.agentStarting(sessionId) ||
      host.reads.startWindingDown(sessionId) ||
      hasPendingLocalReplyQueueing(paneKey) ||
      host.deps.store.connectorReplies().hasInFlightWrite(sessionId)
    ) {
      return reasons.working
    }
    return null
  }

  const checkSyncInner = (liveBot: Bot): string | null => {
    if (getStructuredAgentSessionHost() !== host) {
      return reasons.changed
    }
    const linkStore = readLinkStoreStrict(runtime)
    if (!linkStore) {
      return reasons.unknown
    }
    const seam = runtime.getExternalConversationSeam?.()
    const inspected = inspectPhysicalLinksForClose(linkStore, liveBot, chatIds)
    if (inspected.kind === 'malformed') {
      return reasons.unknown
    }
    if (inspected.kind === 'ambiguous') {
      return snapshot ? reasons.changed : reasons.ambiguous
    }
    if (inspected.kind === 'none') {
      if (seamHasLinkedSession(seam, chatIds)) {
        return reasons.unknown
      }
      if (snapshot !== null) {
        return reasons.changed
      }
      initialUnlinked = true
      return null
    }
    if (initialUnlinked) {
      return reasons.changed
    }
    const match = inspected.match
    if (!isSameBotSideThreadLink(match, liveBot, sessionId)) {
      return snapshot ? reasons.changed : reasons.linked
    }
    if (!isReadySeam(seam)) {
      return reasons.unknown
    }
    if (snapshot && (snapshot.seam !== seam || snapshot.linkStore !== linkStore)) {
      return reasons.changed
    }
    const { link, workspace } = match
    if (hasPendingLinkFacts(link)) {
      return reasons.working
    }
    const hostReason = checkLiveHostAndOutbox(link.paneKey)
    if (hostReason) {
      return hostReason
    }
    const key = { source: link.source, externalId: link.externalId }
    const seamSnap = seam.captureCloseSnapshot(key, sessionId, link.paneKey)
    if (!seamSnap.ready) {
      return reasons.unknown
    }
    if (!seamSnap.idle) {
      return reasons.working
    }
    const conv = host.deps.store.getConversation(sessionId)!
    const replyJournal = host.deps.store.connectorReplies()
    const baseState = {
      seam,
      linkStore,
      match,
      botId: liveBot.id,
      worktreeId: workspace.worktreeId,
      agent: link.agent,
      agentSwitchFence: link.agentSwitchFence,
      account: link.account,
      createdAt: link.createdAt,
      admittedSendCount: host.deps.store.admittedSendCount(sessionId),
      lineageRev: host.deps.store.lineageRevision(),
      currentFence: conv.currentFence,
      provider: conv.provider,
      providerSwitchedAtFence: host.deps.store.getRecord(sessionId)?.providerSwitchedAtFence,
      reopenedAt: conv.reopenedAt,
      deliveryGeneration: seamSnap.deliveryGeneration,
      deliveryClearCount: seamSnap.deliveryClearCount
    }
    if (!snapshot) {
      const linkWritePin = pinConversationLinkWrite(linkStore, key)
      const chainPin = seam.pinCloseActivity(key)
      const outboxWritePin = replyJournal.pinSessionWrite(sessionId)
      snapshot = {
        ...baseState,
        linkWritePin,
        linkWriteRev: linkWritePin.revision(),
        chainPin,
        chainRevision: chainPin.revision(),
        outboxWritePin,
        outboxWriteRev: outboxWritePin.revision()
      }
      return null
    }
    return sameSnapshot(snapshot, {
      ...baseState,
      linkWriteRev: snapshot.linkWritePin.revision(),
      chainRevision: snapshot.chainPin.revision(),
      outboxWriteRev: snapshot.outboxWritePin.revision()
    })
      ? null
      : reasons.changed
  }

  const checkSync = (liveBot: Bot): string | null => {
    try {
      return checkSyncInner(liveBot)
    } catch {
      return reasons.unknown
    }
  }

  const checkDurable = async (): Promise<string | null> => {
    if (!snapshot) {
      return null
    }
    try {
      const detached = await readStructuredAgentSessionDetachedJobs(host.deps, sessionId)
      if (detached === 'running') {
        return reasons.working
      }
      if (detached !== 'none') {
        return reasons.unknown
      }
    } catch {
      return reasons.unknown
    }
    try {
      if (await host.deps.recoveryCapsule?.holds(sessionId)) {
        return reasons.working
      }
      const offered = await host.restartResume.offeredCuts()
      if (offered.has(sessionId)) {
        return reasons.working
      }
    } catch {
      return reasons.unknown
    }
    try {
      const replyRows = await host.deps.store.connectorReplies().read(sessionId)
      if (replyRows.length > 0) {
        return reasons.working
      }
    } catch {
      return reasons.unknown
    }
    const resumeState = await readChatResumeStateForClose(chat, sessionId, snapshot.match, {
      loaded: host.hasSession(sessionId)
    })
    if (resumeState === 'busy' || resumeState === 'awaits_resume') {
      return reasons.working
    }
    if (resumeState === 'unreadable') {
      return reasons.unknown
    }
    const asyncQuestion = await readUnansweredAsyncQuestionForClose(host, sessionId)
    if (asyncQuestion === 'open') {
      return reasons.working
    }
    if (asyncQuestion === 'unreadable') {
      return reasons.unknown
    }
    return null
  }

  return {
    checkSync,
    isLinked: () => snapshot !== null,
    checkDurable,
    dispose: () => {
      snapshot?.linkWritePin.release()
      snapshot?.chainPin.release()
      snapshot?.outboxWritePin.release()
    }
  }
}
