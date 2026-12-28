// Read-only admission checks for explicitly closing an idle owner side chat bound to a connector.
import type { OrcaSessionId } from '#shared/agent-session/identity/orca-session-address'
import type { Bot } from '#shared/bot-types'
import type { ExternalConversationLink } from '#shared/connectors/external-conversation-link'
import { folderWorkspaceKey } from '#shared/workspace/identity/workspace-scope'
import type { StructuredAgentSessionHost } from '../native-chat/agent-session-wire/host/structured-agent-session-host'
import { readStructuredAgentSessionDetachedJobs } from '../native-chat/agent-session-wire/termination/structured-agent-session-detached-jobs'
import type { OrcaRuntimeService } from '../runtime/orca-runtime'
import { readOpenAsyncQuestion } from './external-conversation-async-questions'
import { chatPaneKey, type ConversationChat } from './external-conversation-chat'
import {
  findLink,
  findLinkForPane,
  findLinksForSession,
  type ExternalConversationLinkStore,
  type LinkedConversation
} from './external-conversation-links'
import { readChatResumeStateForClose } from './external-conversation-resume'
import type { ExternalConversationSeam } from './external-conversation-seam'

export type ConnectorCloseReasons = {
  working: string
  unknown: string
  changed: string
  linked: string
  ambiguous: string
}

type CapturedConnectorSnapshot = {
  linked: LinkedConversation
  botId: string
  worktreeId: string
  agent: ExternalConversationLink['agent']
  agentSwitchFence: number | undefined
  createdAt: number
  admittedSendCount: number
  lineageRev: object
  currentFence: number
  provider: string
  providerSwitchedAtFence: number | undefined
  reopenedAt: number | undefined
  chainToken: number
  deliveryGeneration: object | undefined
  deliveryClearCount: number
}

export type ConnectorChatCloseGuard = {
  /** Synchronous read-only validation; call before async checks, after async checks, and inside `admitClose`. */
  checkSync: (liveBot: Bot) => string | null
  /** True once `checkSync` confirmed this chat is a connector-bound side chat under `--allow-connector`. */
  isLinked: () => boolean
  /** Durable async checks (detached jobs, restart recovery, reply outbox rows, resume/pause/stop-cut, async questions). */
  checkDurable: () => Promise<string | null>
}

function linkIdentityKey({ workspace, link }: LinkedConversation): string {
  return JSON.stringify([
    workspace.sshHostId,
    workspace.worktreeId,
    link.source,
    link.externalId,
    link.sessionId,
    link.paneKey
  ])
}

function collectAuthoritativeLinks(
  store: ExternalConversationLinkStore,
  chatIds: readonly string[]
): LinkedConversation[] {
  const unique = new Map<string, LinkedConversation>()
  for (const id of chatIds) {
    for (const linked of findLinksForSession(store, id)) {
      unique.set(linkIdentityKey(linked), linked)
    }
    const byPane = findLinkForPane(store, chatPaneKey(id))
    if (byPane) {
      unique.set(linkIdentityKey(byPane), byPane)
    }
  }
  return [...unique.values()]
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

function isLinkStore(value: unknown): value is ExternalConversationLinkStore {
  return (
    typeof value === 'object' &&
    value !== null &&
    (('getAllWorktreeMeta' in value && typeof value.getAllWorktreeMeta === 'function') ||
      ('getFolderWorkspaces' in value && typeof value.getFolderWorkspaces === 'function'))
  )
}

function readLinkStoreStrict(
  runtime: Pick<OrcaRuntimeService, 'requireStore'>
): { ok: true; store: ExternalConversationLinkStore | null } | { ok: false } {
  if (typeof runtime.requireStore !== 'function') {
    return { ok: true, store: null }
  }
  try {
    const store: unknown = runtime.requireStore()
    return { ok: true, store: isLinkStore(store) ? store : null }
  } catch {
    return { ok: false }
  }
}

function sameSnapshot(a: CapturedConnectorSnapshot, b: CapturedConnectorSnapshot): boolean {
  return (
    a.linked.link.source === b.linked.link.source &&
    a.linked.link.externalId === b.linked.link.externalId &&
    a.linked.link.sessionId === b.linked.link.sessionId &&
    a.linked.link.paneKey === b.linked.link.paneKey &&
    a.botId === b.botId &&
    a.worktreeId === b.worktreeId &&
    a.agent === b.agent &&
    a.agentSwitchFence === b.agentSwitchFence &&
    a.createdAt === b.createdAt &&
    a.admittedSendCount === b.admittedSendCount &&
    a.lineageRev === b.lineageRev &&
    a.currentFence === b.currentFence &&
    a.provider === b.provider &&
    a.providerSwitchedAtFence === b.providerSwitchedAtFence &&
    a.reopenedAt === b.reopenedAt &&
    a.chainToken === b.chainToken &&
    a.deliveryGeneration === b.deliveryGeneration &&
    a.deliveryClearCount === b.deliveryClearCount
  )
}

function sameBotThreadLink(
  store: ExternalConversationLinkStore,
  candidate: LinkedConversation,
  liveBot: Bot,
  sessionId: OrcaSessionId
): boolean {
  const { workspace, link } = candidate
  const expectedWorkspaceId = folderWorkspaceKey(liveBot.folderWorkspaceId)
  if (
    workspace.sshHostId !== null ||
    workspace.worktreeId !== expectedWorkspaceId ||
    link.sessionId !== sessionId ||
    link.paneKey !== chatPaneKey(sessionId) ||
    link.bot?.kind !== 'bot' ||
    link.bot.botId !== liveBot.id
  ) {
    return false
  }
  const reverse = findLink(store, { source: link.source, externalId: link.externalId })
  return (
    reverse !== null &&
    reverse.workspace.sshHostId === null &&
    reverse.workspace.worktreeId === expectedWorkspaceId &&
    reverse.link.sessionId === sessionId &&
    reverse.link.paneKey === link.paneKey &&
    reverse.link.bot?.kind === 'bot' &&
    reverse.link.bot.botId === liveBot.id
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
    seam && typeof seam.captureCloseSnapshot === 'function' && seam.signal && !seam.signal.aborted
  )
}

/** Creates a revisioned, read-only guard for closing an optional connector-bound bot side chat. */
export function createConnectorChatCloseGuard(input: {
  runtime: OrcaRuntimeService
  host: StructuredAgentSessionHost
  sessionId: OrcaSessionId
  chatIds: readonly string[]
  allowConnector: boolean
  reasons: ConnectorCloseReasons
}): ConnectorChatCloseGuard {
  const { runtime, host, sessionId, chatIds, allowConnector, reasons } = input
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: StructuredAgentSessionHost implements ConversationChat in runtimeChatHost.
  const chat = host as unknown as ConversationChat
  let snapshot: CapturedConnectorSnapshot | null = null
  let initialUnlinked = false

  const checkSync = (liveBot: Bot): string | null => {
    const seam = runtime.getExternalConversationSeam?.()
    if (!allowConnector) {
      if (seamHasLinkedSession(seam, chatIds)) {
        return reasons.linked
      }
      const storeRead = readLinkStoreStrict(runtime)
      if (
        storeRead.ok &&
        storeRead.store &&
        collectAuthoritativeLinks(storeRead.store, chatIds).length > 0
      ) {
        return reasons.linked
      }
      return null
    }
    const storeRead = readLinkStoreStrict(runtime)
    if (!storeRead.ok) {
      return reasons.unknown
    }
    const linkStore = storeRead.store
    const links = linkStore ? collectAuthoritativeLinks(linkStore, chatIds) : []
    const seamLinked = seamHasLinkedSession(seam, chatIds)
    if (links.length === 0) {
      if (seamLinked) {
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
    if (!linkStore) {
      return reasons.unknown
    }
    if (links.length > 1) {
      return snapshot ? reasons.changed : reasons.ambiguous
    }
    const candidate = links[0]!
    if (!sameBotThreadLink(linkStore, candidate, liveBot, sessionId)) {
      return snapshot ? reasons.changed : reasons.linked
    }
    if (!isReadySeam(seam)) {
      return reasons.unknown
    }
    const { link, workspace } = candidate
    if (hasPendingLinkFacts(link)) {
      return reasons.working
    }
    const conv = host.deps.store.getConversation(sessionId)
    if (!conv || conv.ownerObservation.claimStatus === 'conflicted') {
      return reasons.unknown
    }
    if (host.reads.agentStarting(sessionId) || host.reads.startWindingDown(sessionId)) {
      return reasons.working
    }
    const seamSnap = seam.captureCloseSnapshot(
      { source: link.source, externalId: link.externalId },
      sessionId,
      link.paneKey
    )
    if (!seamSnap.ready) {
      return reasons.unknown
    }
    if (!seamSnap.idle) {
      return reasons.working
    }
    const current: CapturedConnectorSnapshot = {
      linked: candidate,
      botId: liveBot.id,
      worktreeId: workspace.worktreeId,
      agent: link.agent,
      agentSwitchFence: link.agentSwitchFence,
      createdAt: link.createdAt,
      admittedSendCount: host.deps.store.admittedSendCount(sessionId),
      lineageRev: host.deps.store.lineageRevision(),
      currentFence: conv.currentFence,
      provider: conv.provider,
      providerSwitchedAtFence: host.deps.store.getRecord(sessionId)?.providerSwitchedAtFence,
      reopenedAt: conv.reopenedAt,
      chainToken: seamSnap.chainToken,
      deliveryGeneration: seamSnap.deliveryGeneration,
      deliveryClearCount: seamSnap.deliveryClearCount
    }
    if (!snapshot) {
      snapshot = current
      return null
    }
    return sameSnapshot(snapshot, current) ? null : reasons.changed
  }

  const checkDurable = async (): Promise<string | null> => {
    if (!snapshot) {
      return null
    }
    const detached = await readStructuredAgentSessionDetachedJobs(host.deps, sessionId)
    if (detached === 'running') {
      return reasons.working
    }
    if (detached !== 'none') {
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
    const resumeState = await readChatResumeStateForClose(chat, sessionId, snapshot.linked, {
      loaded: host.hasSession(sessionId)
    })
    if (resumeState === 'busy' || resumeState === 'awaits_resume') {
      return reasons.working
    }
    if (resumeState === 'unreadable') {
      return reasons.unknown
    }
    let asyncReadFailed = false
    const openAsync = await readOpenAsyncQuestion(chat, sessionId, undefined, () => {
      asyncReadFailed = true
    })
    if (asyncReadFailed) {
      return reasons.unknown
    }
    if (openAsync !== null) {
      return reasons.working
    }
    return null
  }

  return {
    checkSync,
    isLinked: () => snapshot !== null,
    checkDurable
  }
}
