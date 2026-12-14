// Posts the reply of a turn the owner's Feishu/Lark DM didn't ask for (a worker's report waking the
// chat, or words typed in Orca). The asked-for turn keeps draining through the reply outbox; this
// never doubles it. Group threads are out of scope (mirroring there is a follow-up).
import { createHash } from 'node:crypto'
import { isLarkDm, isLarkOwnerDm } from '../../shared/connectors/lark-direct-message'
import type { ConnectorAsker } from '../../shared/connectors/connector-cloud-contract'
import type {
  ExternalConversationLink,
  ExternalConversationOpener
} from '../../shared/connectors/external-conversation-link'
import { conversationOpener } from '../../shared/connectors/slack-mirror-state'
import type { ConversationEvent } from '../external-conversations/external-conversation-events'
import {
  findLink,
  findLinkForSession,
  writeLink,
  type ExternalConversationLinkStore
} from '../external-conversations/external-conversation-links'
import type { ExternalConversationSeam } from '../external-conversations/external-conversation-seam'
import type { ConversationKey } from '../external-conversations/external-conversation-types'
import type { ConversationTurnEnd } from '../external-conversations/slack-mirror-held'
import type { SlackMirrorTurn } from '../external-conversations/slack-mirror'
import { deliverLarkAnswer, type LarkDeliveryTarget } from './lark-bridge-delivery'
import { parseLarkConversationExternalId } from './lark-message-text'
import type { LarkRestClient } from './lark-rest-client'
import type { LarkStateStore } from './lark-state-store'

export type LarkMirrorDeps = {
  store: ExternalConversationLinkStore
  /** Tells the watching connector a turn's end; false while none watches. */
  emitTurnEnd: (event: ConversationTurnEnd) => boolean
}

/** How many refused DMs keep their one-time notice: bounded by a tenant's membership, and the oldest
 *  is forgotten past this, so a long-lived host cannot keep one entry per refused DM forever. */
const NOTICED_LIMIT = 64

/** The Feishu/Lark half of the mirror seam: a turn the owner's DM didn't ask for (a worker's report
 *  waking the chat, or words typed in Orca) releases its end so LarkBridge posts the reply. Unlike
 *  Slack, Lark doesn't post the owner's typed words first, so the release just tells the end. A turn
 *  that answered a delivery is heard, which its end says: the outbox owns it, so no refusal is logged. */
export class LarkMirror {
  // A member's DM stays the owner's loss until they DM again: it notices once, not every turn.
  // Capped, so the set can't grow for the life of the host process (see NOTICED_LIMIT).
  private readonly noticed = new Set<string>()

  constructor(private readonly deps: LarkMirrorDeps) {}

  /** Records who began a DM conversation, from the delivery the router already admitted through its
   *  owner gate. An older link (no opener) heals on its next delivery, and a stale stamp heals too:
   *  one an older build left without its owner id, or one still saying member for the peer that is
   *  now the owner. A `bot-chat` p2p key has one peer, so the admitted asker is that peer and only
   *  the owner's own admission may replace a stamp that already knows its owner id. */
  recordOpener(key: ConversationKey, asker: ConnectorAsker): void {
    const linked = findLink(this.deps.store, key)
    if (!linked || !isLarkDm(linked.link)) {
      return
    }
    const opener = { ...conversationOpener(asker), openId: asker.userId }
    if (linked.link.opener && !openerSupersedes(linked.link.opener, opener)) {
      return
    }
    writeLink(this.deps.store, linked.workspace, { ...linked.link, opener })
  }

  /** The owner DM's unasked turn, told so LarkBridge posts its reply; null for a group thread or a
   *  chat whose DM is someone else's. A link that is a DM but not the owner's refuses here and says
   *  so once: the bot's shared Chat answers whichever DM wrote last, so a member's DM displaces the
   *  owner's link, and the owner's turns stay in Orca until they DM again (which re-links it). A
   *  `heard` turn answered a delivery, so the outbox owns it and nothing here would post it: a refusal
   *  then reports no loss, and is not logged. */
  turnEnded(sessionId: string, heard: boolean): SlackMirrorTurn | null {
    const linked = findLinkForSession(this.deps.store, sessionId)
    if (!linked) {
      return null
    }
    if (isLarkOwnerDm(linked.link)) {
      return {
        release: (event) => {
          this.deps.emitTurnEnd(event)
        }
      }
    }
    if (isLarkDm(linked.link) && !heard) {
      const externalId = linked.link.externalId
      const notice = [
        '[lark-bridge] unasked turn not mirrored: the DM is not the owner’s',
        { appId: parseLarkConversationExternalId(externalId)?.appId ?? null, externalId }
      ] as const
      if (this.firstNotice(externalId)) {
        console.warn(...notice)
      } else {
        console.debug(...notice)
      }
    }
    return null
  }

  /** Whether this DM's loss is news: true for its first refused turn, false after. The most recent
   *  `NOTICED_LIMIT` are kept in insertion order and the oldest is evicted, so the set stays bounded. */
  private firstNotice(externalId: string): boolean {
    const seen = this.noticed.delete(externalId)
    this.noticed.add(externalId)
    if (this.noticed.size > NOTICED_LIMIT) {
      const oldest = this.noticed.values().next()
      if (!oldest.done) {
        this.noticed.delete(oldest.value)
      }
    }
    return !seen
  }
}

/** Whether a fresh stamp replaces a stored opener: a stamp an older build left without its owner id
 *  never proves the owner, and the owner's own admission replaces a member's or a previous owner's.
 *  A member's admission never replaces one that has an owner id, so it cannot take the owner's DM. */
function openerSupersedes(
  kept: ExternalConversationOpener,
  stamp: ExternalConversationOpener
): boolean {
  return (
    kept.openId === undefined ||
    (stamp.role === 'owner' && (kept.role !== 'owner' || kept.openId !== stamp.openId))
  )
}

/** Lark's message-create API caps a delivery uuid at 50 characters; deliverLarkAnswer reserves five
 *  for its `:card`/`:file` suffix, so the base stays at 45 or fewer. 32 hex (128 bits) keeps a turn's
 *  uuid stable and distinct across turns well within that. */
const LARK_MIRROR_DIGEST_CHARS = 32

/** A stable id per mirrored delivery: a retry or a restart's re-run reuses it, so Lark posts one
 *  card, not a second. The turn's start (`turnId`) names it; a turn that began before the watch (e.g.
 *  across a restart) has none, so its end clock (`at`) stands in — that end still dedupes, but two
 *  ends of such a turn at different clocks would post twice. Mirroring is best-effort with no durable
 *  retry: nothing re-runs a mirror delivery, and the reply outbox owns every asked-for turn. */
export function larkMirrorUuid(externalId: string, turnId: number | null, at: number): string {
  const digest = createHash('sha256')
    .update(`${externalId}:${turnId ?? at}`)
    .digest('hex')
    .slice(0, LARK_MIRROR_DIGEST_CHARS)
  return `lark-mirror-${digest}`
}

/** The owner DM a mirrored turn posts to; null for a group thread, which mirroring leaves alone. */
export function resolveLarkDmTarget(
  stateStore: LarkStateStore,
  appId: string,
  externalId: string,
  botName: string
): LarkDeliveryTarget | null {
  const parsed = parseLarkConversationExternalId(externalId)
  if (!parsed || parsed.appId !== appId) {
    return null
  }
  if (stateStore.findThread(appId, { threadId: parsed.containerId })) {
    return null
  }
  return { appId, botName, chatId: parsed.containerId, isGroup: false }
}

/** The bound link proven to be the owner's DM at the moment of posting: it is the owner's DM link for
 *  this exact conversation, and its opener's id still matches the credential's trusted owner. Null when
 *  it cannot be proven (a member's DM, an unpaired app, a link with no opener, or a rebound chat). */
export function larkOwnerDmLink(
  deps: {
    seam: () => ExternalConversationSeam | null
    getOwnerOpenId: (appId: string) => string | null
  },
  appId: string,
  externalId: string
): ExternalConversationLink | null {
  const seam = deps.seam()
  const chat = seam?.linkedChat({ source: 'lark', externalId })
  const link = chat && seam ? seam.linkForSession(chat.sessionId) : null
  const ownerOpenId = deps.getOwnerOpenId(appId)
  if (
    !link ||
    link.externalId !== externalId ||
    !isLarkOwnerDm(link) ||
    !ownerOpenId ||
    link.opener?.openId !== ownerOpenId
  ) {
    return null
  }
  return link
}

/** Whether the end still belongs to the chat the DM is bound to now. A rebind while the end was reading
 *  its turn (a new Home Chat took the DM, or the chat was linked into another pane or workspace) leaves
 *  the old end stale, so its reply stays in Orca instead of reaching the new chat's DM. Both reads are
 *  synchronous, so no rebind can slip in between the owner proof and this check. */
function endedByBoundChat(
  deps: { seam: () => ExternalConversationSeam | null },
  link: ExternalConversationLink,
  event: ConversationTurnEnd
): boolean {
  const chat = deps.seam()?.linkedChat({ source: 'lark', externalId: link.externalId })
  return chat?.worktreeId === event.worktreeId && link.paneKey === event.paneKey
}

/** Whether a run's own conversation is the bot's owner DM: the mirror posts its turn end there, so a
 *  proactive post to that same DM would be a second card. */
export function larkOwnerDmSession(
  seam: () => ExternalConversationSeam | null,
  getOwnerOpenId: (appId: string) => string | null,
  sessionId: string,
  onlyAppId?: string
): boolean {
  const externalId = seam()?.linkForSession(sessionId)?.externalId
  const parsed = externalId ? parseLarkConversationExternalId(externalId) : null
  return (
    !!parsed &&
    !!externalId &&
    (!onlyAppId || parsed.appId === onlyAppId) &&
    larkOwnerDmLink({ seam, getOwnerOpenId }, parsed.appId, externalId) !== null
  )
}

/** A mirrored turn's reply to the owner DM: the stable uuid makes a retry or restart re-run a
 *  no-op, and a group thread (no DM target) is left alone. Any other event is a no-op. */
export async function deliverLarkMirrorTurn(
  deps: {
    stateStore: LarkStateStore
    getBotNameForApp: (appId: string) => string
    seam: () => ExternalConversationSeam | null
    getOwnerOpenId: (appId: string) => string | null
  },
  replyInThreadDisabled: Set<string>,
  client: LarkRestClient | null,
  event: ConversationEvent
): Promise<void> {
  if (!client || event.kind !== 'turn-ended' || !event.mirror) {
    return
  }
  const externalId = event.conversation.externalId
  const parsed = parseLarkConversationExternalId(externalId)
  // A run that chose its Feishu result posts it through the result path alone; this turn is not a
  // second delivery, whatever app this DM belongs to.
  if (event.mirror === 'run-posts-feishu') {
    if (parsed) {
      // The expected outcome for an explicit Feishu result, not a fault: hourly automations would
      // otherwise warn on every run.
      console.debug('[lark-bridge] mirrored turn skipped: the run posts its Feishu result itself', {
        appId: parsed.appId,
        externalId
      })
    }
    return
  }
  const markdown = event.lastAssistantMessage?.trim()
  if (!parsed || !markdown) {
    return
  }
  const botName = deps.getBotNameForApp(parsed.appId)
  const target = resolveLarkDmTarget(deps.stateStore, parsed.appId, externalId, botName)
  if (!target) {
    return
  }
  // The destination must be the owner's DM, proven now from the trusted owner identity — never a
  // member's DM that displaced the owner's link on the bot's shared Chat.
  const link = larkOwnerDmLink(deps, parsed.appId, externalId)
  if (!link) {
    console.warn('[lark-bridge] mirrored turn refused: DM is not the owner’s', {
      appId: parsed.appId,
      externalId
    })
    return
  }
  // The end must be the bound chat's own: the DM is rebound to a new chat while an older end waits to
  // post, and that older chat's answer belongs to Orca, not to the chat that holds the DM now.
  if (!endedByBoundChat(deps, link, event)) {
    console.warn('[lark-bridge] mirrored turn refused: the DM is bound to another chat', {
      appId: parsed.appId,
      externalId,
      paneKey: event.paneKey
    })
    return
  }
  const tookMs =
    event.turnId !== null && event.at > event.turnId ? event.at - event.turnId : undefined
  const footerText =
    tookMs !== undefined ? `${botName} · Took ${Math.max(1, Math.round(tookMs / 1_000))}s` : botName
  await deliverLarkAnswer(client, target, markdown, footerText, {
    replyInThreadDisabled,
    uuid: larkMirrorUuid(externalId, event.turnId, event.at)
  }).catch((error: unknown) => console.warn('[lark-bridge] mirrored turn delivery failed', error))
}
