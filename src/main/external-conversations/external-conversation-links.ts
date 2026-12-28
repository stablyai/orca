import type { AgentMessageSource } from '../../shared/agent-session/journal/agent-session-message-source'
import { isConversationReport } from './external-conversation-turn-opener'
import {
  conversationPlaceText,
  type ChatMailPlace,
  type ExternalConversationLink
} from '../../shared/connectors/external-conversation-link'
import type { AgentPaneWorkspace } from '../agent-hooks/observations/agent-transition-detector'
import {
  readWorkspaceRecord,
  writeWorkspaceRecord
} from '../runtime/workspaces/metadata/workspace-activity-records'
import type { ConversationKey } from './external-conversation-types'
import { revokeAgentSessionPublicationFences } from '../runtime/agent-session/agent-session-publication-fence'
import {
  createExternalConversationLinkIndex,
  type ExternalConversationLinkStore,
  type LinkedConversation
} from './external-conversation-link-index'
import { linksOf, parseExternalConversationLink } from './external-conversation-link-parser'

export { linksOf }
export type { ExternalConversationLinkStore, LinkedConversation }

/** Skip malformed links so hand edits or newer host shapes do not break reads. */
export function readLinks(
  store: ExternalConversationLinkStore,
  workspace: AgentPaneWorkspace
): ExternalConversationLink[] {
  const record = readWorkspaceRecord(store, workspace)
  return linksOf(record?.externalConversations)
}

export function sameConversation(
  link: ExternalConversationLink,
  key: { source: string; externalId: string }
): boolean {
  return link.source === key.source && link.externalId === key.externalId
}

export type ConversationLinkWritePin = {
  /** Monotonic revision of link writes/removals for this conversation while pinned. */
  revision: () => number
  /** Releases this active pin so the map retains no idle entries. */
  release: () => void
}

type LinkWritePinEntry = { refs: number; rev: number }
type SwitchOwnerState = { seq: number; owners: Map<string, number> }

const linkWritePins = new WeakMap<ExternalConversationLinkStore, Map<string, LinkWritePinEntry>>()
const pendingSwitchOwners = new WeakMap<ExternalConversationLinkStore, SwitchOwnerState>()

function linkWriteKey(key: { source: string; externalId: string }): string {
  return JSON.stringify([key.source, key.externalId])
}

/** Claims unique ownership for a pendingAgentSwitch mutation so only the latest writer may roll back. */
export function claimPendingSwitchOwner(
  store: ExternalConversationLinkStore,
  key: { source: string; externalId: string }
): number {
  let state = pendingSwitchOwners.get(store)
  if (!state) {
    state = { seq: 0, owners: new Map() }
    pendingSwitchOwners.set(store, state)
  }
  state.seq += 1
  state.owners.set(linkWriteKey(key), state.seq)
  return state.seq
}

/** True while `token` still owns the latest pendingAgentSwitch state for this conversation. */
export function isPendingSwitchOwner(
  store: ExternalConversationLinkStore,
  key: { source: string; externalId: string },
  token: number
): boolean {
  return pendingSwitchOwners.get(store)?.owners.get(linkWriteKey(key)) === token
}

/** Invalidates any prior pendingAgentSwitch rollback owner for this conversation. */
export function invalidatePendingSwitchOwner(
  store: ExternalConversationLinkStore,
  key: { source: string; externalId: string }
): void {
  pendingSwitchOwners.get(store)?.owners.delete(linkWriteKey(key))
}

/** Releases `token` from the owner map only if it is still the active owner (leaves durable state untouched). */
export function releasePendingSwitchOwner(
  store: ExternalConversationLinkStore,
  key: { source: string; externalId: string },
  token: number
): void {
  const owners = pendingSwitchOwners.get(store)?.owners
  const k = linkWriteKey(key)
  if (owners?.get(k) === token) {
    owners.delete(k)
  }
}

function bumpLinkWriteRevision(
  store: ExternalConversationLinkStore,
  key: { source: string; externalId: string }
): void {
  const entry = linkWritePins.get(store)?.get(linkWriteKey(key))
  if (entry) {
    entry.rev += 1
  }
}

/** Pins write-revision tracking for a conversation's link mutations during an active close attempt. */
export function pinConversationLinkWrite(
  store: ExternalConversationLinkStore,
  key: { source: string; externalId: string }
): ConversationLinkWritePin {
  let byConversation = linkWritePins.get(store)
  if (!byConversation) {
    byConversation = new Map()
    linkWritePins.set(store, byConversation)
  }
  const k = linkWriteKey(key)
  let entry = byConversation.get(k)
  if (!entry) {
    entry = { refs: 0, rev: 0 }
    byConversation.set(k, entry)
  }
  entry.refs += 1
  let released = false
  return {
    revision: () => entry.rev,
    release: () => {
      if (released) {
        return
      }
      released = true
      entry.refs -= 1
      if (entry.refs <= 0) {
        byConversation.delete(k)
      }
    }
  }
}

/** A pane answers one conversation, so linking it takes it from any earlier one (e.g. a bot's Chat). */
export function writeLink(
  store: ExternalConversationLinkStore,
  workspace: AgentPaneWorkspace,
  link: ExternalConversationLink,
  options?: { keepPendingSwitchOwner?: number }
): void {
  const prior = readLinks(store, workspace)
  const others = prior.filter(
    (existing) => !sameConversation(existing, link) && existing.paneKey !== link.paneKey
  )
  const replaced = prior.filter(
    (existing) => sameConversation(existing, link) || existing.paneKey === link.paneKey
  )
  const before = replaced[0]
  const identityChanged =
    replaced.length !== 1 ||
    !before ||
    before.sessionId !== link.sessionId ||
    before.bot?.botId !== link.bot?.botId ||
    !sameConversation(before, link)
  if (identityChanged) {
    revokeAgentSessionPublicationFences(
      [link, ...replaced].map((key) => JSON.stringify(['conversation', key.source, key.externalId]))
    )
  }
  const validated = parseExternalConversationLink(link) ?? link
  const switchChanged =
    identityChanged ||
    before?.pendingAgentSwitch?.agent !== validated.pendingAgentSwitch?.agent ||
    before?.pendingAgentSwitch?.baseFence !== validated.pendingAgentSwitch?.baseFence
  writeWorkspaceRecord(store, workspace, { externalConversations: [...others, validated] })
  // Keep close-pin revision tracking conservative even if post-write read-back throws.
  bumpLinkWriteRevision(store, validated)
  for (const old of replaced) {
    if (!sameConversation(old, validated)) {
      bumpLinkWriteRevision(store, old)
    }
  }
  const invalidateOwners = () => {
    if (
      switchChanged &&
      (options?.keepPendingSwitchOwner === undefined ||
        !isPendingSwitchOwner(store, validated, options.keepPendingSwitchOwner))
    ) {
      invalidatePendingSwitchOwner(store, validated)
    }
    for (const old of replaced) {
      if (!sameConversation(old, validated)) {
        invalidatePendingSwitchOwner(store, old)
      }
    }
  }
  // The record writer refuses ambiguous hosts or missing folders; verify that the link actually persisted.
  let persisted = false
  try {
    persisted = readLinks(store, workspace).some((current) => current.paneKey === link.paneKey)
  } catch (error) {
    // Post-write read-back threw, so durability is ambiguous; invalidate defensively before rethrowing.
    invalidateOwners()
    throw error
  }
  if (!persisted) {
    throw new Error('external_conversation_link_unwritten')
  }
  invalidateOwners()
}

/** Drops a conversation's link, as when its chat is gone; null when there was none. */
export function removeLink(
  store: ExternalConversationLinkStore,
  key: ConversationKey
): LinkedConversation | null {
  const linked = findLink(store, key)
  if (linked) {
    revokeAgentSessionPublicationFences([
      JSON.stringify(['conversation', key.source, key.externalId])
    ])
    const kept = readLinks(store, linked.workspace).filter((link) => !sameConversation(link, key))
    writeWorkspaceRecord(store, linked.workspace, { externalConversations: kept })
    bumpLinkWriteRevision(store, key)
    let stillPresent = false
    try {
      stillPresent = readLinks(store, linked.workspace).some((link) => sameConversation(link, key))
    } catch (error) {
      // Post-write read-back threw, so removal is ambiguous; invalidate defensively before rethrowing.
      invalidatePendingSwitchOwner(store, key)
      throw error
    }
    if (!stillPresent) {
      invalidatePendingSwitchOwner(store, key)
    }
  }
  return linked
}

const index = createExternalConversationLinkIndex((value) => linksOf(value))

/** Read canonical rows on every host; the locator map can hide same-path workspaces on other hosts. */
export const allLinks = index.allLinks
export const findLink = index.findLink
export const findLinkForPane = index.findLinkForPane
export const findLinksForSession = index.findLinksForSession
export const findLinkForSession = index.findLinkForSession

/** Whether the chat answers a Slack thread, so its replies are written in Slack's markup. */
export function sessionRepliesInSlack(
  store: ExternalConversationLinkStore,
  sessionId: string
): boolean {
  return findLinksForSession(store, sessionId).some(({ link }) => link.source === 'slack')
}

/** The conversation a chat is bound to, as its bot reads it, and whether its answer to this mail
 *  lands there (only mail finishing its ask does); null for an unlinked chat or a bot's own Chat. */
export function chatMailPlace(
  store: ExternalConversationLinkStore,
  sessionId: string,
  from: AgentMessageSource
): ChatMailPlace | null {
  const linked = findLinkForSession(store, sessionId)
  if (!linked || linked.link.bot?.kind === 'bot-chat') {
    return null
  }
  const mail = { kind: 'message' as const, role: 'user' as const, blocks: [], from }
  return { place: conversationPlaceText(linked.link), answersThere: isConversationReport(mail) }
}

export function findConversationChat(
  store: ExternalConversationLinkStore,
  key: ConversationKey,
  botId?: string
): { worktreeId: string; sessionId: string; bot?: ExternalConversationLink['bot'] } | null {
  const linked = findLink(store, key)
  return linked && (!botId || linked.link.bot?.botId === botId)
    ? {
        worktreeId: linked.workspace.worktreeId,
        sessionId: linked.link.sessionId,
        ...(linked.link.bot ? { bot: linked.link.bot } : {})
      }
    : null
}

export function requireLink(
  store: ExternalConversationLinkStore,
  key: ConversationKey
): LinkedConversation {
  const linked = findLink(store, key)
  if (!linked) {
    throw new Error('external_conversation_not_found')
  }
  return linked
}
