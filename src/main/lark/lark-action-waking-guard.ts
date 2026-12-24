// Waking-conversation guard for Feishu / Lark local chat writes (post and attach).
import type { ConnectorActionResponse } from '../../shared/connector-action-contract'
import { USE_REPLY_REFUSAL, type LocalActionContext } from '../local-connectors/chat-actions'
import { parseLarkConversationExternalId, parseLarkOwnerOpenIdContainer } from './lark-message-text'
import type { LarkRestClient } from './lark-rest-client'
import { getLarkMessage, matchesParsedWaking, type LarkActionHost } from './lark-action-context'
import type { ParsedLarkRef } from './lark-action-refs'

const WAKING_VERIFY_REFUSAL =
  "Couldn't verify whether that Feishu / Lark destination is the conversation that woke you. Nothing sent."

/** Refuses posting/attaching into the waking Feishu conversation (DM, group thread, or same-tenant second app); fails closed on unknown DM or lookup failure. */
export async function checkNotLarkWaking(
  host: LarkActionHost,
  client: LarkRestClient,
  dest: ParsedLarkRef,
  context: LocalActionContext
): Promise<Extract<ConnectorActionResponse, { ok: false }> | null> {
  const waking = context.wakingTarget
  if (!waking || waking.key.source !== 'lark') {
    return null
  }
  const parsed = parseLarkConversationExternalId(waking.key.externalId)
  if (!parsed) {
    return null
  }
  // User open_ids are app-scoped; group chat/thread/message ids are checked across apps regardless of stored tenantName labels.
  if (parsed.appId !== dest.appId && dest.kind === 'user') {
    return null
  }
  const wakingOwner = parseLarkOwnerOpenIdContainer(parsed.containerId)
  if (wakingOwner && dest.kind === 'user') {
    return dest.openId === wakingOwner
      ? { ok: false, refusal: 'use_reply', message: USE_REPLY_REFUSAL }
      : null
  }
  const ownerDmChatId = wakingOwner
    ? host.stateStore
        .listSeenPeople(parsed.appId)
        .find((person) => person.openId === wakingOwner && person.dmChatId)?.dmChatId
    : undefined
  // Without a recorded dmChatId, chat/thread refs may target legitimate groups, so do not fail closed.
  if (wakingOwner && !ownerDmChatId && dest.kind !== 'message') {
    return null
  }
  const wakingContainerId = ownerDmChatId ?? parsed.containerId
  if (matchesParsedWaking(dest, wakingContainerId, host.stateStore, parsed.appId)) {
    return { ok: false, refusal: 'use_reply', message: USE_REPLY_REFUSAL }
  }
  const wakingThread = host.stateStore.findThread(parsed.appId, { threadId: wakingContainerId })
  const wakingIsThread = Boolean(wakingThread) || wakingContainerId.startsWith('omt_')
  // Waking 1:1 DM (non-thread chat_id): compare against the DM sender open_id recorded by LarkRouter; fail closed if unknown.
  if (dest.kind === 'user' && !wakingIsThread) {
    const dmPeer = host.stateStore
      .listSeenPeople(parsed.appId)
      .find((p) => p.dmChatId === wakingContainerId)
    if (!dmPeer) {
      return { ok: false, refusal: 'refused', message: WAKING_VERIFY_REFUSAL }
    }
    return dmPeer.openId === dest.openId
      ? { ok: false, refusal: 'use_reply', message: USE_REPLY_REFUSAL }
      : null
  }
  if (dest.kind === 'thread' && !wakingIsThread) {
    const known =
      host.stateStore.findThread(dest.appId, { threadId: dest.threadId }) ??
      host.stateStore.findThread(parsed.appId, { threadId: dest.threadId })
    if (known?.chatId) {
      return known.chatId === wakingContainerId
        ? { ok: false, refusal: 'use_reply', message: USE_REPLY_REFUSAL }
        : null
    }
    const rootPage = await client
      .listMessages({
        containerId: dest.threadId,
        containerIdType: 'thread',
        sortType: 'ByCreateTimeAsc',
        pageSize: 1
      })
      .catch(() => null)
    const rootMsg = rootPage?.items[0]
    if (!rootMsg?.chatId) {
      return { ok: false, refusal: 'refused', message: WAKING_VERIFY_REFUSAL }
    }
    if (matchesParsedWaking(dest, wakingContainerId, host.stateStore, parsed.appId, rootMsg)) {
      return { ok: false, refusal: 'use_reply', message: USE_REPLY_REFUSAL }
    }
  }
  if (dest.kind === 'message') {
    // Always verify the message's actual chat/thread from Lark; caller-supplied dest.chatId is untrusted.
    const msg = await getLarkMessage(client, dest.messageId).catch(() => null)
    if (!msg) {
      return { ok: false, refusal: 'refused', message: WAKING_VERIFY_REFUSAL }
    }
    if (matchesParsedWaking(dest, wakingContainerId, host.stateStore, parsed.appId, msg)) {
      return { ok: false, refusal: 'use_reply', message: USE_REPLY_REFUSAL }
    }
  }
  return null
}
