// Closed owner-tab reopen lifecycle for linked bot side chats: early baseline, live host revalidation, and defensive reopen.
import type { ClosedTabReopenHandle, ConversationBots } from './external-conversation-bots'
import { refusalOf } from './external-conversation-chain'
import type { ConversationChat, ConversationChatHost } from './external-conversation-chat'
import type { LinkableChat } from './external-conversation-chat-delivery'
import { findLink, type ExternalConversationLinkStore } from './external-conversation-links'
import { refused, type ConversationKey, type Delivery } from './external-conversation-types'

export type DeliveryBindingMode =
  | { kind: 'existing' }
  | {
      kind: 'fresh'
      prior: {
        sessionId: string
        botId: string | undefined
        botKind: 'bot' | 'bot-chat' | undefined
      } | null
    }

export function bindingModeForStart(
  existing: {
    link: { sessionId: string; bot?: { botId: string; kind: 'bot' | 'bot-chat' } }
  } | null,
  chat: Pick<LinkableChat, 'sessionId'>
): DeliveryBindingMode {
  if (existing && existing.link.sessionId === chat.sessionId) {
    return { kind: 'existing' }
  }
  return {
    kind: 'fresh',
    prior: existing
      ? {
          sessionId: existing.link.sessionId,
          botId: existing.link.bot?.botId,
          botKind: existing.link.bot?.kind
        }
      : null
  }
}

/** Allows deliberate same-bot Home Chat replacement on `send` while rejecting concurrent foreign rebinds. */
export function bindingModeForSend(
  link: { sessionId: string; bot?: { botId: string; kind: 'bot' | 'bot-chat' } },
  chat: Pick<LinkableChat, 'sessionId' | 'bot'>
): DeliveryBindingMode {
  if (
    link.bot?.kind === 'bot-chat' &&
    chat.bot?.kind === 'bot-chat' &&
    link.bot.botId === chat.bot.botId &&
    link.sessionId !== chat.sessionId
  ) {
    return {
      kind: 'fresh',
      prior: { sessionId: link.sessionId, botId: link.bot.botId, botKind: link.bot.kind }
    }
  }
  return { kind: 'existing' }
}

/** Runs a post-accept side effect defensively so store/reconciliation errors never discard a completed receipt. */
export function runPostAcceptEffectSafely(
  sessionId: string,
  label: string,
  effect: () => void
): void {
  try {
    effect()
  } catch (error) {
    console.warn(`[connectors] post-accept ${label} failed; preserving accepted receipt`, {
      sessionId,
      error
    })
  }
}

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

/** Verifies existing deliveries stay bound to the same target and fresh starts have no concurrent conflicting binding. */
export function isDeliveryBindingStillValid(
  store: ExternalConversationLinkStore,
  key: ConversationKey,
  chat: LinkableChat,
  binding: DeliveryBindingMode
): boolean {
  const linked = findLink(store, key)
  if (binding.kind === 'existing') {
    if (!linked || linked.link.sessionId !== chat.sessionId) {
      return false
    }
    if (chat.bot?.kind === 'bot') {
      return linked.link.bot?.kind === 'bot' && linked.link.bot.botId === chat.bot.botId
    }
    return true
  }
  if (!linked) {
    return binding.prior === null
  }
  if (
    linked.link.sessionId === chat.sessionId &&
    (chat.bot?.kind !== 'bot' ||
      (linked.link.bot?.kind === 'bot' && linked.link.bot.botId === chat.bot.botId))
  ) {
    return true
  }
  return (
    binding.prior !== null &&
    linked.link.sessionId === binding.prior.sessionId &&
    linked.link.bot?.botId === binding.prior.botId &&
    linked.link.bot?.kind === binding.prior.botKind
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

/** Captures an early baseline before async preparation and always disposes it in finally (even on thrown lookups). */
export async function withEarlyClosedTabBaseline<T>(
  input: Parameters<typeof captureEarlyBotClosedTabBaseline>[0],
  run: (baseline: EarlyClosedTabBaseline | null) => Promise<T>
): Promise<T> {
  const baseline = captureEarlyBotClosedTabBaseline(input)
  try {
    return await run(baseline)
  } finally {
    disposeEarlyClosedTabBaseline(baseline)
  }
}

async function reopenClosedBotTabSafely(
  handle: ClosedTabReopenHandle | null,
  sessionId: string,
  bindingValid: () => boolean
): Promise<void> {
  if (!handle) {
    return
  }
  try {
    if (!bindingValid()) {
      return
    }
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
    // Fail closed on automatic reopen across host replacement so a later user close on the new host is never overridden.
    return { aborted: false, initialHost, reopen: null, baselineCaptured: true, ensuredInDelivery }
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
  binding: DeliveryBindingMode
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
  const { store, bots, chatHost, key, chat, binding, signal, initialHost, baselineCaptured } = input
  let { reopen } = input
  const liveHost = await chatHost.ensure()
  if (signal.aborted) {
    return { kind: 'aborted' }
  }
  if (!isDeliveryBindingStillValid(store, key, chat, binding)) {
    return { kind: 'refused', delivery: refused('agent_not_reachable') }
  }
  if (liveHost !== initialHost) {
    disposeClosedBotTabReopenSafely(reopen, chat.sessionId)
    // Capture reopen only when no baseline existed yet (initially null host -> first live host); fail closed on A -> B swap.
    reopen =
      liveHost && !baselineCaptured && matchesExistingBotSideChat(store, key, chat) && chat.bot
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
  binding: DeliveryBindingMode
  signal: AbortSignal
  earlyBaseline?: EarlyClosedTabBaseline | null
  fetchImages: (resolvedChatHost: ConversationChatHost | undefined) => Promise<readonly string[]>
  dispatch: (
    resolvedChatHost: ConversationChatHost | undefined,
    images: readonly string[],
    bindingValid: () => boolean
  ) => Promise<Delivery>
}): Promise<Delivery> {
  const {
    store,
    bots,
    chatHost,
    key,
    chat,
    binding,
    signal,
    earlyBaseline,
    fetchImages,
    dispatch
  } = input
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
  const bindingValid = () => isDeliveryBindingStillValid(store, key, chat, binding)
  try {
    const images = await fetchImages(resolvedChatHost)
    // Check cancellation and binding validity immediately after image I/O on both same and replaced hosts.
    if (signal.aborted) {
      return refused(refusalOf(signal))
    }
    if (!bindingValid()) {
      return refused('agent_not_reachable')
    }
    if (chatHost && (pre.initialHost === null || chatHost.current() !== pre.initialHost)) {
      const next = await revalidateHostAfterImages({
        store,
        bots,
        chatHost,
        key,
        chat,
        binding,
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
    const delivered = await dispatch(resolvedChatHost, images, bindingValid)
    if (delivered.outcome === 'accepted') {
      await reopenClosedBotTabSafely(reopen, chat.sessionId, bindingValid)
    }
    return delivered
  } finally {
    disposeClosedBotTabReopenSafely(reopen, chat.sessionId)
  }
}
