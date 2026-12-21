// Waking-conversation guard for Feishu / Lark local chat writes (post and attach).
import { botLarkApps } from '../../shared/bot-types'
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
  const sameApp = parsed.appId === dest.appId
  const apps = botLarkApps(context.bot)
  const wakingApp = apps.find((a) => a.appId === parsed.appId)
  const destApp = apps.find((a) => a.appId === dest.appId)
  const sameTenant = Boolean(
    wakingApp &&
    destApp &&
    wakingApp.region === destApp.region &&
    (!wakingApp.tenantName || !destApp.tenantName || wakingApp.tenantName === destApp.tenantName)
  )
  // User open_ids are app-scoped; group chat/thread/message ids are tenant-scoped.
  if (!sameApp && (dest.kind === 'user' || !sameTenant)) {
    return null
  }
  if (matchesParsedWaking(dest, parsed.containerId, host.stateStore, parsed.appId)) {
    return { ok: false, refusal: 'use_reply', message: USE_REPLY_REFUSAL }
  }
  const wakingThread = host.stateStore.findThread(parsed.appId, { threadId: parsed.containerId })
  const wakingIsThread = Boolean(wakingThread) || parsed.containerId.startsWith('omt_')
  // Waking 1:1 DM (non-thread chat_id): compare against the DM sender open_id recorded by LarkRouter; fail closed if unknown.
  if (
    dest.kind === 'user' &&
    !wakingIsThread &&
    !parseLarkOwnerOpenIdContainer(parsed.containerId)
  ) {
    const dmPeer = host.stateStore
      .listSeenPeople(parsed.appId)
      .find((p) => p.dmChatId === parsed.containerId)
    if (!dmPeer) {
      return { ok: false, refusal: 'refused', message: WAKING_VERIFY_REFUSAL }
    }
    return dmPeer.openId === dest.openId
      ? { ok: false, refusal: 'use_reply', message: USE_REPLY_REFUSAL }
      : null
  }
  if (
    dest.kind === 'thread' &&
    !wakingIsThread &&
    !parseLarkOwnerOpenIdContainer(parsed.containerId)
  ) {
    const known = host.stateStore.findThread(dest.appId, { threadId: dest.threadId })
    if (known?.chatId) {
      return known.chatId === parsed.containerId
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
    if (!rootPage) {
      return { ok: false, refusal: 'refused', message: WAKING_VERIFY_REFUSAL }
    }
    const rootMsg = rootPage.items[0]
    if (
      rootMsg &&
      matchesParsedWaking(dest, parsed.containerId, host.stateStore, parsed.appId, rootMsg)
    ) {
      return { ok: false, refusal: 'use_reply', message: USE_REPLY_REFUSAL }
    }
  }
  if (dest.kind === 'message') {
    // Always verify the message's actual chat/thread from Lark; caller-supplied dest.chatId is untrusted.
    const msg = await getLarkMessage(client, dest.messageId).catch(() => null)
    if (!msg) {
      return { ok: false, refusal: 'refused', message: WAKING_VERIFY_REFUSAL }
    }
    if (matchesParsedWaking(dest, parsed.containerId, host.stateStore, parsed.appId, msg)) {
      return { ok: false, refusal: 'use_reply', message: USE_REPLY_REFUSAL }
    }
  }
  return null
}
