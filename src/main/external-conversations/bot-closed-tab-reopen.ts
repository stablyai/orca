// Closed owner-tab reopen lifecycle for linked bot side chats: early baseline, live host revalidation, and defensive reopen.
import type { ClosedTabReopenHandle, ConversationBots } from './external-conversation-bots'
import { refusalOf } from './external-conversation-chain'
import type { ConversationChat, ConversationChatHost } from './external-conversation-chat'
import type { LinkableChat } from './external-conversation-chat-delivery'
import { findLink, type ExternalConversationLinkStore } from './external-conversation-links'
import { refused, type ConversationKey, type Delivery } from './external-conversation-types'

export type EarlyClosedTabBaseline = {
  botId: string
  sessionId: string
  hostPresent: boolean
  host: ConversationChat | null
  handle: ClosedTabReopenHandle | null
}

function captureReopenSafely(
  bots: ConversationBots | undefined,
  key: ConversationKey,
  botId: string,
  sessionId: string
): ClosedTabReopenHandle | null {
  if (!bots?.prepareClosedTabReopen) {
    return null
  }
  try {
    return bots.prepareClosedTabReopen({ key, botId, sessionId }) ?? null
  } catch (error) {
    console.warn('[connectors] preparing closed bot tab reopen failed', { sessionId, error })
    return null
  }
}

function liveCheckingChatHost(
  chatHost: ConversationChatHost | undefined,
  pinned: ConversationChat | null
): ConversationChatHost | undefined {
  if (!chatHost || !pinned) {
    return chatHost
  }
  return {
    current: () => chatHost.current(),
    ensure: async () => {
      const live = chatHost.current()
      return live === pinned ? pinned : await chatHost.ensure()
    },
    onChanged: chatHost.onChanged
  }
}

function matchesExistingBotSideChat(
  store: ExternalConversationLinkStore,
  key: ConversationKey,
  chat: LinkableChat
): boolean {
  const linked = findLink(store, key)
  return Boolean(
    chat.bot?.kind === 'bot' &&
    linked?.link.bot?.kind === 'bot' &&
    linked.link.bot.botId === chat.bot.botId &&
    linked.link.sessionId === chat.sessionId
  )
}

export function disposeClosedBotTabReopenSafely(
  handle: ClosedTabReopenHandle | null,
  sessionId: string
): void {
  if (!handle) {
    return
  }
  try {
    handle.dispose()
  } catch (error) {
    console.warn('[connectors] cleaning up closed bot tab reopen handle failed', {
      sessionId,
      error
    })
  }
}

export function disposeEarlyClosedTabBaseline(
  baseline: EarlyClosedTabBaseline | null | undefined
): void {
  if (baseline) {
    disposeClosedBotTabReopenSafely(baseline.handle, baseline.sessionId)
  }
}

/** Synchronously captures the target link and explicit-closure baseline before async preparation runs. */
export function captureEarlyBotClosedTabBaseline(input: {
  store: ExternalConversationLinkStore
  bots: ConversationBots | undefined
  chatHost: ConversationChatHost | undefined
  key: ConversationKey
}): EarlyClosedTabBaseline | null {
  const { store, bots, chatHost, key } = input
  const linked = findLink(store, key)
  if (!linked || linked.link.bot?.kind !== 'bot' || !bots?.prepareClosedTabReopen) {
    return null
  }
  const { botId } = linked.link.bot
  const { sessionId } = linked.link
  const currentHost = chatHost?.current() ?? null
  if (!currentHost) {
    return { botId, sessionId, hostPresent: false, host: null, handle: null }
  }
  return {
    botId,
    sessionId,
    hostPresent: true,
    host: currentHost,
    handle: captureReopenSafely(bots, key, botId, sessionId)
  }
}

async function reopenClosedBotTabSafely(
  handle: ClosedTabReopenHandle | null,
  sessionId: string
): Promise<void> {
  if (!handle) {
    return
  }
  try {
    await handle.reopen()
  } catch (error) {
    console.warn(
      '[connectors] reopening closed bot tab after accepted delivery failed; use `orca bot chats open` to restore it',
      { sessionId, error }
    )
  }
}

type PreImageReopenState =
  | { aborted: true }
  | {
      aborted: false
      initialHost: ConversationChat | null
      reopen: ClosedTabReopenHandle | null
      baselineCaptured: boolean
      ensuredInDelivery: boolean
    }

async function resolvePreImageReopenState(input: {
  store: ExternalConversationLinkStore
  bots: ConversationBots | undefined
  chatHost: ConversationChatHost | undefined
  key: ConversationKey
  chat: LinkableChat
  signal: AbortSignal
  earlyBaseline?: EarlyClosedTabBaseline | null
}): Promise<PreImageReopenState> {
  const { store, bots, chatHost, key, chat, signal, earlyBaseline } = input
  const sameEarly =
    earlyBaseline &&
    chat.bot?.kind === 'bot' &&
    earlyBaseline.botId === chat.bot.botId &&
    earlyBaseline.sessionId === chat.sessionId
      ? earlyBaseline
      : null
  if (earlyBaseline && !sameEarly) {
    disposeClosedBotTabReopenSafely(earlyBaseline.handle, earlyBaseline.sessionId)
  }
  const canReopen =
    matchesExistingBotSideChat(store, key, chat) && Boolean(bots?.prepareClosedTabReopen)
  if (!canReopen || !chat.bot) {
    disposeClosedBotTabReopenSafely(sameEarly?.handle ?? null, chat.sessionId)
    return {
      aborted: false,
      initialHost: chatHost?.current() ?? null,
      reopen: null,
      baselineCaptured: false,
      ensuredInDelivery: false
    }
  }
  let initialHost: ConversationChat | null = null
  let ensuredInDelivery = false
  if (chatHost) {
    if (sameEarly?.hostPresent && sameEarly.host && chatHost.current() === sameEarly.host) {
      initialHost = sameEarly.host
    } else {
      initialHost = await chatHost.ensure()
      ensuredInDelivery = initialHost !== null
      if (signal.aborted) {
        disposeClosedBotTabReopenSafely(sameEarly?.handle ?? null, chat.sessionId)
        return { aborted: true }
      }
    }
  }
  if (sameEarly?.hostPresent) {
    if (!sameEarly.handle) {
      return {
        aborted: false,
        initialHost,
        reopen: null,
        baselineCaptured: true,
        ensuredInDelivery
      }
    }
    if (initialHost === sameEarly.host) {
      return {
        aborted: false,
        initialHost,
        reopen: sameEarly.handle,
        baselineCaptured: true,
        ensuredInDelivery
      }
    }
    disposeClosedBotTabReopenSafely(sameEarly.handle, chat.sessionId)
    const reopen = initialHost
      ? captureReopenSafely(bots, key, chat.bot.botId, chat.sessionId)
      : null
    return { aborted: false, initialHost, reopen, baselineCaptured: true, ensuredInDelivery }
  }
  if (initialHost) {
    const reopen = captureReopenSafely(bots, key, chat.bot.botId, chat.sessionId)
    return { aborted: false, initialHost, reopen, baselineCaptured: true, ensuredInDelivery }
  }
  return {
    aborted: false,
    initialHost: null,
    reopen: null,
    baselineCaptured: false,
    ensuredInDelivery
  }
}

async function revalidateHostAfterImages(input: {
  store: ExternalConversationLinkStore
  bots: ConversationBots | undefined
  chatHost: ConversationChatHost
  key: ConversationKey
  chat: LinkableChat
  signal: AbortSignal
  initialHost: ConversationChat | null
  reopen: ClosedTabReopenHandle | null
  baselineCaptured: boolean
}): Promise<
  | { kind: 'aborted' }
  | { kind: 'refused'; delivery: Delivery }
  | {
      kind: 'ready'
      chatHost: ConversationChatHost | undefined
      reopen: ClosedTabReopenHandle | null
    }
> {
  const { store, bots, chatHost, key, chat, signal, initialHost, baselineCaptured } = input
  let { reopen } = input
  const liveHost = await chatHost.ensure()
  if (signal.aborted) {
    return { kind: 'aborted' }
  }
  if (chat.bot?.kind === 'bot' && !matchesExistingBotSideChat(store, key, chat)) {
    return { kind: 'refused', delivery: refused('agent_not_reachable') }
  }
  if (liveHost !== initialHost) {
    const hadClosedHandle = reopen !== null
    disposeClosedBotTabReopenSafely(reopen, chat.sessionId)
    reopen =
      liveHost && chat.bot?.kind === 'bot' && (!baselineCaptured || hadClosedHandle)
        ? captureReopenSafely(bots, key, chat.bot.botId, chat.sessionId)
        : null
  }
  return { kind: 'ready', chatHost: liveCheckingChatHost(chatHost, liveHost), reopen }
}

/** Runs image loading + delivery with early closure capture, post-image abort/host revalidation, and defensive reopen. */
export async function deliverBotSideChatWithReopen(input: {
  store: ExternalConversationLinkStore
  bots: ConversationBots | undefined
  chatHost: ConversationChatHost | undefined
  key: ConversationKey
  chat: LinkableChat
  signal: AbortSignal
  earlyBaseline?: EarlyClosedTabBaseline | null
  fetchImages: (resolvedChatHost: ConversationChatHost | undefined) => Promise<readonly string[]>
  dispatch: (
    resolvedChatHost: ConversationChatHost | undefined,
    images: readonly string[]
  ) => Promise<Delivery>
}): Promise<Delivery> {
  const { store, bots, chatHost, key, chat, signal, earlyBaseline, fetchImages, dispatch } = input
  const pre = await resolvePreImageReopenState({
    store,
    bots,
    chatHost,
    key,
    chat,
    signal,
    earlyBaseline
  })
  if (pre.aborted) {
    return refused(refusalOf(signal))
  }
  let { reopen } = pre
  let resolvedChatHost = pre.ensuredInDelivery
    ? liveCheckingChatHost(chatHost, pre.initialHost)
    : chatHost
  try {
    const images = await fetchImages(resolvedChatHost)
    // Check cancellation immediately after image I/O before link/switch side effects or dispatch.
    if (signal.aborted) {
      return refused(refusalOf(signal))
    }
    if (chatHost && (pre.initialHost === null || chatHost.current() !== pre.initialHost)) {
      const next = await revalidateHostAfterImages({
        store,
        bots,
        chatHost,
        key,
        chat,
        signal,
        initialHost: pre.initialHost,
        reopen,
        baselineCaptured: pre.baselineCaptured
      })
      if (next.kind === 'aborted') {
        return refused(refusalOf(signal))
      }
      if (next.kind === 'refused') {
        return next.delivery
      }
      resolvedChatHost = next.chatHost
      reopen = next.reopen
    }
    const delivered = await dispatch(resolvedChatHost, images)
    if (delivered.outcome === 'accepted') {
      await reopenClosedBotTabSafely(reopen, chat.sessionId)
    }
    return delivered
  } finally {
    disposeClosedBotTabReopenSafely(reopen, chat.sessionId)
  }
}
