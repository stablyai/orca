import { DESKTOP_READ_WINDOW } from '../native-chat/transcript-watching/transcript-watch-contract'
import { ipcMain, type IpcMainEvent, type WebContents } from 'electron'
import type { AgentType } from '../../shared/agent-status/contracts/agent-status-types'
import type {
  NativeChatMessage,
  NativeChatTurnLifecycle
} from '../../shared/native-chat/native-chat-types'

import { subscribeNativeChatTranscript } from '../native-chat/transcript-watch'
import { readNativeChatTranscriptTail } from '../native-chat/transcript-tail-reader'
import type {
  NativeChatTranscriptSubscription,
  SubscribeNativeChatTranscriptArgs
} from '../native-chat/transcript-watching/transcript-watch-contract'
import { abortWhenRendererGone } from './renderer-requests/renderer-lifetime-abort'
import { getStructuredAgentSessionHost } from '../native-chat/agent-session-wire/host/structured-agent-session-registry'
import { openNativeChatTranscript } from '../native-chat/transcript-discovery/native-chat-open-wake'
import type { IpcHandleRegistrar } from './lazy-ipc-handle-group'
import { resolveSessionFilePath } from '../native-chat/session-file-resolver'
import type { GrokTranscriptLookup } from '../../shared/native-chat/grok-transcript-lookup'
import { HOST_COPY } from '../../shared/host-copy/host-copy'
import { translateReasoningText } from '../native-chat/translation/reasoning-translation'
import {
  authorizeReasoningWithToken,
  captureReasoningAuthorization,
  clearReasoningTranslationAuthorizations,
  isReasoningTranslationRequestAuthorized
} from '../native-chat/translation/reasoning-translation-authorization'
import { isFullTrustUIRendererMainFrame } from './ui'

export type NativeChatReadSessionArgs = {
  agent: AgentType
  sessionId: string
  /** Recent-turn window; increase it to page backward. */
  limit?: number
  /** Hook-authoritative path when session IDs no longer identify transcript filenames. */
  transcriptPath?: string
  /** The user opened or paged this chat: may start its stopped WSL distro (E9). Absent never does. */
  wakeWslDistro?: boolean
  /** Provider row cursor for an older page; absent reads the newest window. */
  beforeOffset?: number
}

const isTranscriptCursor = (value: unknown): value is number =>
  typeof value === 'number' && Number.isSafeInteger(value) && value >= 0

async function readSession(args: NativeChatReadSessionArgs) {
  const { agent, sessionId } = args
  const limit = args.limit && args.limit > 0 ? Math.floor(args.limit) : DESKTOP_READ_WINDOW
  const wake = args.wakeWslDistro === true
  const { transcriptPath, waking } = openNativeChatTranscript(sessionId, args.transcriptPath, wake)
  await waking
  return readNativeChatTranscriptTail({
    agent,
    sessionId,
    transcriptPath,
    limit,
    beforeOffset: isTranscriptCursor(args.beforeOffset) ? args.beforeOffset : undefined,
    sourceOrder: true
  })
}

export type NativeChatSubscribeArgs = {
  /** Renderer ID unique within WebContents, echoed on updates to route each viewer. */
  subscriptionId: string
  agent: AgentType
  sessionId: string
  /** Authoritative transcript path from the agent hook (providerSession). */
  transcriptPath?: string
  limit?: number
  /** The user opened this chat: may start its stopped WSL distro (E9). Absent never does. */
  wakeWslDistro?: boolean
}

export type NativeChatAppendedPayload = {
  subscriptionId: string
  frame:
    | {
        type: 'snapshot'
        messages: NativeChatMessage[]
        hasMore: boolean
        error?: string
        lifecycle?: NativeChatTurnLifecycle
        /** The current window has no transcript yet; do not treat it as settled history. */
        pending?: boolean
      }
    | {
        type: 'replacement'
        messages: NativeChatMessage[]
        hasMore: boolean
        lifecycle?: NativeChatTurnLifecycle
      }
    | {
        type: 'appended'
        messages: NativeChatMessage[]
        lifecycle?: NativeChatTurnLifecycle
      }
    /** Desktop-only: rows already shown, rewritten in place under the same ids. */
    | { type: 'updated'; messages: NativeChatMessage[] }
}

type LiveSubscription = {
  subscription: NativeChatTranscriptSubscription
}

type PendingSubscription = {
  controller: AbortController
}

// A renderer document owns its viewers; replacement, crash, or destruction releases them.
const liveSubscriptions = new Map<number, Map<string, LiveSubscription>>()
// Retire pending setup on unsubscribe/destruction before it can publish a late watcher.
const pendingSubscriptions = new Map<number, Map<string, PendingSubscription>>()
const senderLifetimes = new Map<number, ReturnType<typeof abortWhenRendererGone>>()

export function teardownSubscription(senderId: number, subscriptionId: string): void {
  const pendingBySubId = pendingSubscriptions.get(senderId)
  pendingBySubId?.get(subscriptionId)?.controller.abort()
  pendingBySubId?.delete(subscriptionId)
  if (pendingBySubId?.size === 0) {
    pendingSubscriptions.delete(senderId)
  }
  const bySubId = liveSubscriptions.get(senderId)
  const live = bySubId?.get(subscriptionId)
  if (!live || !bySubId) {
    return
  }
  live.subscription.unsubscribe()
  bySubId.delete(subscriptionId)
  if (bySubId.size === 0) {
    liveSubscriptions.delete(senderId)
  }
}

function teardownAllForSender(senderId: number): void {
  const lifetime = senderLifetimes.get(senderId)
  senderLifetimes.delete(senderId)
  lifetime?.dispose()
  clearReasoningTranslationAuthorizations(senderId)
  for (const pending of pendingSubscriptions.get(senderId)?.values() ?? []) {
    pending.controller.abort()
  }
  pendingSubscriptions.delete(senderId)
  const bySubId = liveSubscriptions.get(senderId)
  if (!bySubId) {
    return
  }
  for (const live of bySubId.values()) {
    live.subscription.unsubscribe()
  }
  liveSubscriptions.delete(senderId)
}

function registerSenderCleanup(sender: WebContents): AbortSignal {
  const existing = senderLifetimes.get(sender.id)
  if (existing) {
    return existing.signal
  }
  const lifetime = abortWhenRendererGone(sender)
  const onRendererGone = (): void => teardownAllForSender(sender.id)
  senderLifetimes.set(sender.id, {
    signal: lifetime.signal,
    dispose: () => {
      lifetime.signal.removeEventListener('abort', onRendererGone)
      lifetime.dispose()
    }
  })
  lifetime.signal.addEventListener('abort', onRendererGone, { once: true })
  return lifetime.signal
}

function beginPendingSubscription(senderId: number, subscriptionId: string): PendingSubscription {
  teardownSubscription(senderId, subscriptionId)
  const pending = { controller: new AbortController() }
  const bySubId = pendingSubscriptions.get(senderId) ?? new Map<string, PendingSubscription>()
  bySubId.set(subscriptionId, pending)
  pendingSubscriptions.set(senderId, bySubId)
  return pending
}

function takePendingSubscription(
  senderId: number,
  subscriptionId: string,
  pending: PendingSubscription
): boolean {
  const bySubId = pendingSubscriptions.get(senderId)
  if (bySubId?.get(subscriptionId) !== pending) {
    return false
  }
  bySubId.delete(subscriptionId)
  if (bySubId.size === 0) {
    pendingSubscriptions.delete(senderId)
  }
  return true
}

async function handleSubscribe(event: IpcMainEvent, args: NativeChatSubscribeArgs): Promise<void> {
  const sender = event.sender
  if (sender.isDestroyed()) {
    return
  }
  const authorization = captureReasoningAuthorization(sender.id, event.senderFrame)
  const { subscriptionId, agent, sessionId, transcriptPath } = args
  const limit = args.limit && args.limit > 0 ? Math.floor(args.limit) : DESKTOP_READ_WINDOW
  const pending = beginPendingSubscription(sender.id, subscriptionId)
  const rendererSignal = registerSenderCleanup(sender)
  const canPublish = (): boolean =>
    !sender.isDestroyed() && !rendererSignal.aborted && !pending.controller.signal.aborted
  const publish = (frame: NativeChatAppendedPayload['frame']): void => {
    if (canPublish()) {
      authorizeReasoningWithToken(sender, authorization, frame)
      const payload: NativeChatAppendedPayload = { subscriptionId, frame }
      sender.send('nativeChat:appended', payload)
    }
  }

  // Only the user's open may start the distro; the watch that follows stays background.
  const opened = openNativeChatTranscript(sessionId, transcriptPath, args.wakeWslDistro === true)
  const subscribeArgs: SubscribeNativeChatTranscriptArgs = {
    agent,
    sessionId,
    transcriptPath: opened.transcriptPath,
    initialLimit: limit,
    sourceOrder: true,
    // Legacy clients ignore pending but still stop spinning on the empty snapshot.
    onTranscriptPending: () =>
      publish({ type: 'snapshot', messages: [], hasMore: false, pending: true }),
    // Put initial drain errors on the first frame so clients cannot remain stuck loading.
    onInitialSnapshot: (messages, hasMore, _beforeOffset, error, lifecycle) =>
      publish({
        type: 'snapshot',
        messages,
        hasMore,
        ...(error ? { error } : {}),
        ...(lifecycle ? { lifecycle } : {})
      }),
    onReplace: (messages, hasMore, _beforeOffset, lifecycle) =>
      publish({ type: 'replacement', messages, hasMore, ...(lifecycle ? { lifecycle } : {}) }),
    onUpdate: (messages) => publish({ type: 'updated', messages }),
    onAppend: (messages, lifecycle) =>
      publish({ type: 'appended', messages, ...(lifecycle ? { lifecycle } : {}) })
  }
  let subscription: NativeChatTranscriptSubscription
  try {
    if (opened.waking) {
      await opened.waking
    }
    subscription = await subscribeNativeChatTranscript(subscribeArgs, pending.controller.signal)
  } catch {
    takePendingSubscription(sender.id, subscriptionId, pending)
    return
  }

  // Publish only the generation still owning this subscription after async path resolution.
  const stillCurrent = takePendingSubscription(sender.id, subscriptionId, pending)
  if (!canPublish() || !stillCurrent) {
    subscription.unsubscribe()
    return
  }
  const bySubId = liveSubscriptions.get(sender.id) ?? new Map<string, LiveSubscription>()
  const existing = bySubId.get(subscriptionId)
  if (existing) {
    existing.subscription.unsubscribe()
  }
  bySubId.set(subscriptionId, { subscription })
  liveSubscriptions.set(sender.id, bySubId)
  if (!subscription.watching && canPublish()) {
    const payload: NativeChatAppendedPayload = {
      subscriptionId,
      frame: {
        type: 'snapshot',
        messages: [],
        hasMore: false,
        error: HOST_COPY.transcriptUnavailable
      }
    }
    sender.send('nativeChat:appended', payload)
  }
}

/** Test-only: drop all live and pending transcript subscriptions between runs. */
export function clearNativeChatSubscriptions(): void {
  const senderIds = new Set([
    ...senderLifetimes.keys(),
    ...liveSubscriptions.keys(),
    ...pendingSubscriptions.keys()
  ])
  for (const senderId of senderIds) {
    teardownAllForSender(senderId)
  }
  pendingSubscriptions.clear()
}

export function registerNativeChatHandleChannels(ipc: IpcHandleRegistrar = ipcMain): void {
  ipc.handle('nativeChat:readSession', async (event, args: NativeChatReadSessionArgs) => {
    const authorization = captureReasoningAuthorization(event.sender.id, event.senderFrame)
    const result = await readSession(args)
    authorizeReasoningWithToken(event.sender, authorization, result)
    return result
  })
  ipc.handle('nativeChat:resolveGrokTranscriptPath', (_event, lookup: GrokTranscriptLookup) =>
    resolveSessionFilePath('grok', lookup.sessionId, { cwd: lookup.cwd, hostOnly: true })
  )
  // Failure output is local-only because paired hosts do not transmit agent output.
  ipc.handle('nativeChat:conversationNameFailureOutput', (_event, sessionId: unknown) => {
    const naming = getStructuredAgentSessionHost()?.deps.conversationNaming
    return typeof sessionId === 'string' ? (naming?.failureOutput(sessionId) ?? null) : null
  })
  ipc.handle('nativeChat:translateReasoning', (event, args: unknown) => {
    if (
      !isFullTrustUIRendererMainFrame(event) ||
      !isReasoningTranslationRequestAuthorized(event.sender.id, event.senderFrame, args)
    ) {
      throw new Error('Translation request is not authorized for this reasoning block')
    }
    return translateReasoningText(args)
  })
}

export function handleNativeChatSubscribeEvent(
  event: IpcMainEvent,
  args: NativeChatSubscribeArgs
): void {
  void handleSubscribe(event, args)
}

export function registerNativeChatHandlers(): void {
  registerNativeChatHandleChannels(ipcMain)
  ipcMain.on('nativeChat:subscribe', handleNativeChatSubscribeEvent)
  ipcMain.on('nativeChat:unsubscribe', (event, args: { subscriptionId: string }) => {
    teardownSubscription(event.sender.id, args.subscriptionId)
  })
}
