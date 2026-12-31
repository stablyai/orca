// Revalidate every mount against the owner host; cache revisions to spare bytes, never failures.

import { HOSTS_BEFORE, isMethodMissing } from '#shared/older-versions/hosts-before'
import { hasRuntimeRpcErrorCode } from '#shared/remote-runtime/rpc/runtime-rpc-error-code'
import { callRuntimeRpc } from '@/runtime/rpc/calls/runtime-rpc-call'
import { translate } from '@/i18n/i18n'
import type { RuntimeClientTarget } from '../../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import {
  AGENT_SESSION_VISUAL_READ_ERRORS,
  type AgentSessionReadVisualResult,
  type AgentSessionVisualReadError
} from '../../../../../../shared/rpc-contract/structured-agent-session/agent-session-visual-params'
import {
  visualImageLabels,
  type NativeChatVisualImageCall
} from '../../../../../../shared/native-chat/visuals/native-chat-visual-image-loading'
import { createNativeChatVisualShownPages } from '../../../../../../shared/native-chat/visuals/native-chat-visual-shown-pages'

export type NativeChatVisualIdentity = {
  target: RuntimeClientTarget
  sessionId: string
  file: string
}

/** `path`: the visual's absolute path on the chat's host, which opens it like any file there. */
export type NativeChatVisualDocument = {
  revision: string
  html: string
  path: string
  hasLocalImages?: boolean
  hasRetryableImageFailure?: boolean
  staticLinks?: ReadonlySet<string>
}

/** `unavailable`: the host could not answer (contact lost, older host); never a verdict on the file. */
export type NativeChatVisualReadOutcome =
  | { ok: true; document: NativeChatVisualDocument }
  | { ok: false; reason: AgentSessionVisualReadError | 'unavailable' }

const MAX_CACHED_DOCUMENTS = 12
const MAX_CACHED_CHARS = 3 * 1024 * 1024
const READ_TIMEOUT_MS = 15_000
const VISUAL_CACHE_IDLE_TTL_MS = 2 * 60_000

const MAX_SHOWN_CHARS = 12 * 1024 * 1024

// Raw pages as the host sent them, for revalidation; `shown` adds the image reads each last showed.
const cache = new Map<string, NativeChatVisualDocument>()
let rawCacheIdleTimer: ReturnType<typeof setTimeout> | null = null
export const nativeChatVisualImageLabels = () => visualImageLabels(translate)

const shown = createNativeChatVisualShownPages<NativeChatVisualDocument>(
  MAX_SHOWN_CHARS,
  nativeChatVisualImageLabels,
  VISUAL_CACHE_IDLE_TTL_MS
)
const inFlight = new Map<string, Promise<NativeChatVisualReadOutcome>>()
// A fresh read still waiting behind another; later saves join it instead of queueing their own.
const queuedFresh = new Map<string, Promise<NativeChatVisualReadOutcome>>()

export function nativeChatVisualKey(identity: NativeChatVisualIdentity): string {
  const runtime =
    identity.target.kind === 'local' ? 'local' : `environment:${identity.target.environmentId}`
  return JSON.stringify([runtime, identity.sessionId, identity.file])
}

export function peekCachedNativeChatVisual(
  identity: NativeChatVisualIdentity
): NativeChatVisualDocument | null {
  return shown.peek(nativeChatVisualKey(identity))
}

/** Image reads on the chat's host, for its chat or (for a shared copy) its scratch folder. */
export function nativeChatVisualImageCall(
  target: RuntimeClientTarget,
  scope: ({ sessionId: string } | { scratchFolder: string }) & { sharedCopy?: true }
): NativeChatVisualImageCall {
  return async (params) => {
    try {
      return await callRuntimeRpc(
        target,
        'agentSession.readVisualImage',
        { ...scope, ...params },
        { timeoutMs: READ_TIMEOUT_MS }
      )
    } catch (error) {
      const code = 'invalid_argument'
      if (params.literalAmpersands && hasRuntimeRpcErrorCode(error, code)) {
        return { ok: false, error: code }
      }
      return isMethodMissing(error, HOSTS_BEFORE.v1_4_292) ? 'unsupported' : 'unreachable'
    }
  }
}

async function inlineImages(
  key: string,
  identity: NativeChatVisualIdentity,
  outcome: NativeChatVisualReadOutcome
): Promise<NativeChatVisualReadOutcome> {
  if (!outcome.ok) {
    if (outcome.reason !== 'unavailable') {
      shown.forget(key)
    }
    return outcome
  }
  const chat = nativeChatVisualKey({ ...identity, file: '' })
  const document = await shown.inline(
    key,
    chat,
    outcome.document,
    nativeChatVisualImageCall(identity.target, { sessionId: identity.sessionId })
  )
  return document === 'abandoned' ? { ok: false, reason: 'unavailable' } : { ok: true, document }
}

function touchRawCacheIdleTimer(): void {
  if (rawCacheIdleTimer !== null) {
    clearTimeout(rawCacheIdleTimer)
    rawCacheIdleTimer = null
  }
  if (cache.size === 0) {
    return
  }
  rawCacheIdleTimer = setTimeout(() => {
    rawCacheIdleTimer = null
    if (inFlight.size > 0) {
      touchRawCacheIdleTimer()
      return
    }
    cache.clear()
  }, VISUAL_CACHE_IDLE_TTL_MS)
}

function remember(key: string, document: NativeChatVisualDocument): void {
  cache.delete(key)
  cache.set(key, document)
  let chars = 0
  for (const entry of cache.values()) {
    chars += entry.html.length
  }
  for (const [oldestKey, oldest] of cache) {
    if (cache.size <= MAX_CACHED_DOCUMENTS && chars <= MAX_CACHED_CHARS) {
      break
    }
    cache.delete(oldestKey)
    chars -= oldest.html.length
  }
  touchRawCacheIdleTimer()
}

function isKnownReadError(value: unknown): value is AgentSessionVisualReadError {
  return AGENT_SESSION_VISUAL_READ_ERRORS.some((known) => known === value)
}

function interpret(
  key: string,
  result: AgentSessionReadVisualResult | null | undefined
): NativeChatVisualReadOutcome {
  if (!result || typeof result !== 'object') {
    return { ok: false, reason: 'unavailable' }
  }
  if (result.ok) {
    if ('unchanged' in result) {
      const cached = cache.get(key)
      if (cached?.revision === result.revision) {
        // A fork can acquire its own copy while the page bytes stay identical.
        const document =
          typeof result.path === 'string' && result.path !== cached.path
            ? { ...cached, path: result.path }
            : cached
        remember(key, document)
        return { ok: true, document }
      }
      return { ok: false, reason: 'unavailable' }
    }
    if (
      typeof result.html !== 'string' ||
      typeof result.revision !== 'string' ||
      typeof result.path !== 'string'
    ) {
      return { ok: false, reason: 'unavailable' }
    }
    const document = { revision: result.revision, html: result.html, path: result.path }
    remember(key, document)
    return { ok: true, document }
  }
  // Any refusal means the cached revision no longer stands for the file.
  cache.delete(key)
  // Why: a newer host may name a refusal this build does not know; it still reads as "can't show".
  return { ok: false, reason: isKnownReadError(result.error) ? result.error : 'unavailable' }
}

async function readOnce(
  key: string,
  identity: NativeChatVisualIdentity
): Promise<NativeChatVisualReadOutcome> {
  const known = cache.get(key)?.revision
  try {
    const result = await callRuntimeRpc(
      identity.target,
      'agentSession.readVisual',
      {
        sessionId: identity.sessionId,
        file: identity.file,
        ...(known ? { knownRevision: known } : {})
      },
      { timeoutMs: READ_TIMEOUT_MS }
    )
    const outcome = interpret(key, result)
    // An `unchanged` answer for an entry evicted meanwhile: ask once more for the bytes.
    if (!outcome.ok && outcome.reason === 'unavailable' && result?.ok && 'unchanged' in result) {
      cache.delete(key)
      return interpret(
        key,
        await callRuntimeRpc(
          identity.target,
          'agentSession.readVisual',
          { sessionId: identity.sessionId, file: identity.file },
          { timeoutMs: READ_TIMEOUT_MS }
        )
      )
    }
    return outcome
  } catch {
    return { ok: false, reason: 'unavailable' }
  }
}

/** Share concurrent reads; fresh waits for any in-flight read then refetches so post-save reads cannot return pre-save bytes, and saves landing meanwhile share that one refetch. */
export function readNativeChatVisual(
  identity: NativeChatVisualIdentity,
  options?: { fresh?: boolean; signal?: AbortSignal }
): Promise<NativeChatVisualReadOutcome> {
  const key = nativeChatVisualKey(identity)
  return shown.join(key, options?.signal, () => joinRead(key, identity, options?.fresh === true))
}

function joinRead(
  key: string,
  identity: NativeChatVisualIdentity,
  fresh: boolean
): Promise<NativeChatVisualReadOutcome> {
  const pending = inFlight.get(key)
  if (pending && !fresh) {
    return pending
  }
  const queued = queuedFresh.get(key)
  if (queued) {
    return queued
  }
  const start = async (): Promise<NativeChatVisualReadOutcome> => {
    queuedFresh.delete(key)
    return inlineImages(key, identity, await readOnce(key, identity))
  }
  const read = (pending ? pending.then(start) : start()).finally(() => {
    if (inFlight.get(key) === read) {
      inFlight.delete(key)
    }
  })
  if (pending) {
    queuedFresh.set(key, read)
  }
  inFlight.set(key, read)
  return read
}

/** The file as saved now, local image paths as written: what Share publishes, so it never uploads local files. */
export function readNativeChatVisualFile(
  identity: NativeChatVisualIdentity
): Promise<NativeChatVisualReadOutcome> {
  return readOnce(nativeChatVisualKey(identity), identity)
}

/** Whether a failed read may succeed if asked again shortly: contact restored, or the file landing. */
export function isRetryableNativeChatVisualFailure(
  reason: AgentSessionVisualReadError | 'unavailable'
): boolean {
  return reason === 'unavailable' || reason === 'not_found'
}
