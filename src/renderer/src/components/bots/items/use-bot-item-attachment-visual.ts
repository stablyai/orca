// Bounded cache and reconnect-aware attachment reader for Bot Item inline HTML visuals.
import { useEffect, useRef, useState } from 'react'
import { useRuntimeHostStatusSelector } from '@/store/slices/runtime-status/views/use-runtime-status-view'
import type { RuntimeEnvironmentStatus } from '../../../../../shared/remote-runtime/host-status/runtime-host-status'
import type { RuntimeClientTarget } from '../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import {
  readNativeChatVisualAttachment,
  type NativeChatVisualAttachmentDocument
} from '../../../../../shared/native-chat/visuals/native-chat-visual-attachment'
import { createChatAttachmentReader } from '../../native-chat/media/text/native-chat-text-attachment-read'
import { NATIVE_CHAT_VISUAL_RETRY_DELAYS_MS } from '../../native-chat/media/visuals/use-native-chat-visual-document'

const MAX_CACHED_ATTACHMENTS = 24
const MAX_CACHED_ATTACHMENT_CHARS = 6 * 1024 * 1024
const attachmentCache = new Map<string, NativeChatVisualAttachmentDocument>()

export function botItemAttachmentCacheKey(target: RuntimeClientTarget, path: string): string {
  const runtime = target.kind === 'local' ? 'local' : `environment:${target.environmentId}`
  return JSON.stringify([runtime, path])
}

export function hasCachedBotItemAttachment(target: RuntimeClientTarget, path: string): boolean {
  return attachmentCache.get(botItemAttachmentCacheKey(target, path)) !== undefined
}

function rememberAttachment(key: string, doc: NativeChatVisualAttachmentDocument): void {
  attachmentCache.delete(key)
  attachmentCache.set(key, doc)
  let chars = 0
  for (const entry of attachmentCache.values()) {
    chars += entry.html.length
  }
  for (const [oldestKey, oldest] of attachmentCache) {
    if (attachmentCache.size <= MAX_CACHED_ATTACHMENTS && chars <= MAX_CACHED_ATTACHMENT_CHARS) {
      break
    }
    if (oldestKey === key) {
      continue
    }
    attachmentCache.delete(oldestKey)
    chars -= oldest.html.length
  }
}

export type BotItemAttachmentVisualState =
  | { status: 'loading' }
  | { status: 'ready'; document: NativeChatVisualAttachmentDocument }
  | { status: 'unavailable'; retryable?: boolean }

function selectRemoteContactKey(entry: RuntimeEnvironmentStatus | undefined): string {
  return entry?.snapshot?.verification === 'verified' && entry.snapshot.transport === 'ready'
    ? `${entry.connectionGeneration ?? 0}:${entry.hostContactEpoch ?? 0}`
    : ''
}

function waitFor(ms: number, signal: AbortSignal): Promise<boolean> {
  return new Promise((resolve) => {
    const timer = setTimeout(() => resolve(!signal.aborted), ms)
    signal.addEventListener(
      'abort',
      () => {
        clearTimeout(timer)
        resolve(false)
      },
      { once: true }
    )
  })
}

export function useBotItemAttachmentVisualDocument(
  target: RuntimeClientTarget,
  path: string,
  enabled: boolean
): BotItemAttachmentVisualState {
  const environmentId = target.kind === 'environment' ? target.environmentId : null
  const [state, setState] = useState<BotItemAttachmentVisualState>(() => {
    const cached = attachmentCache.get(botItemAttachmentCacheKey(target, path))
    return cached ? { status: 'ready', document: cached } : { status: 'loading' }
  })
  // Subscribe while loading or recovering from transport loss so reconnects retry with a fresh reader,
  // while settled visuals and terminal failures (size, decoding, not found) drop the subscription.
  const watchRemoteReconnect =
    enabled &&
    environmentId !== null &&
    (state.status === 'loading' || (state.status === 'unavailable' && state.retryable === true))
  const remoteContactKey = useRuntimeHostStatusSelector(
    watchRemoteReconnect ? environmentId : null,
    selectRemoteContactKey
  )
  const [reconnects, setReconnects] = useState(0)
  const lastRemoteContactKeyRef = useRef<string | null>(null)
  useEffect(() => {
    if (!watchRemoteReconnect) {
      lastRemoteContactKeyRef.current = null
      return
    }
    const previous = lastRemoteContactKeyRef.current
    lastRemoteContactKeyRef.current = remoteContactKey
    if (previous !== null && remoteContactKey !== '' && remoteContactKey !== previous) {
      setReconnects((count) => count + 1)
    }
  }, [watchRemoteReconnect, remoteContactKey])

  useEffect(() => {
    if (!enabled) {
      return
    }
    const targetNow: RuntimeClientTarget =
      environmentId === null ? { kind: 'local' } : { kind: 'environment', environmentId }
    const key = botItemAttachmentCacheKey(targetNow, path)
    const cached = attachmentCache.get(key)
    if (cached) {
      setState({ status: 'ready', document: cached })
      return
    }
    if (reconnects > 0) {
      setState((current) => (current.status === 'ready' ? current : { status: 'loading' }))
    }
    const abort = new AbortController()
    const reader = createChatAttachmentReader(targetNow)
    void (async () => {
      for (let retry = 0; ; retry += 1) {
        const outcome = await readNativeChatVisualAttachment({
          read: reader,
          path,
          signal: abort.signal
        })
        if (abort.signal.aborted) {
          return
        }
        if (outcome.ok) {
          rememberAttachment(key, outcome.document)
          setState({ status: 'ready', document: outcome.document })
          return
        }
        const retryable = outcome.reason === 'unavailable'
        const delay = retryable ? NATIVE_CHAT_VISUAL_RETRY_DELAYS_MS[retry] : undefined
        if (delay === undefined) {
          setState({ status: 'unavailable', retryable })
          return
        }
        if (!(await waitFor(delay, abort.signal))) {
          return
        }
      }
    })()
    return () => abort.abort()
  }, [enabled, environmentId, path, reconnects])

  return state
}
