import { readHookAgentProcess } from '../../../agent-status/process/agent-process-presence'
import { readHostVisibleProcess } from '../../../agent-status/process/linux-pid-namespace'
import { parseHookPayloadForPrefetch } from '../../hook-envelope'
import { readFirstString } from '../../interactive-tool'
import type { HookListenerState } from '../../listener-state'
import { extractPromptText } from '../../prompt-fields'
import { readString } from '../../tool-input-preview'
import {
  readFirstTranscriptRecordAsync,
  readLastAssistantFromTranscriptAsync
} from '../../transcript-reader'
import {
  ANTIGRAVITY_TUI_CONVERSATION_EVENT,
  isAntigravityChildConversationHook,
  isAntigravityStopFailed,
  isAntigravityStopStillBusy,
  resolveAntigravityActiveRoot
} from './antigravity-event-rules'
import {
  createCoalescedAntigravityReader,
  createSerializedAntigravityReader,
  readAntigravityUserPromptWithStatCache,
  registerAntigravityPrefetchController
} from './antigravity-transcript-async-reads'
import {
  classifyAndCacheAntigravityTranscriptOrigin,
  createPrefetchedAntigravityTranscriptReads,
  type AntigravityTranscriptOrigin,
  type PrefetchedAntigravityTranscriptReads
} from './antigravity-transcript-prefetch-scope'
import { probeAntigravitySideConversation } from './antigravity-presence-lock'
import { isPlainRecord } from '../../../validation/plain-record'

// Why: longer than multi-second AV opens so a slow open completes cleanly, while a hung open cannot stall a pane forever.
const HOOK_PREFETCH_MAX_MS = 20_000

const ANTIGRAVITY_STATUS_EVENTS = new Set([
  'PreInvocation',
  'PostInvocation',
  'PreToolUse',
  'PostToolUse',
  'Stop'
])

const readCoalescedOrigin = createCoalescedAntigravityReader<unknown>()
const readSerializedText = createSerializedAntigravityReader<string | undefined>()

function asRecord(value: unknown): Record<string, unknown> | undefined {
  return isPlainRecord(value) ? value : undefined
}

function hookPayloadOf(body: unknown): Record<string, unknown> | undefined {
  const envelope = asRecord(body)
  const raw = envelope?.payload
  if (raw === undefined || (typeof raw === 'string' && raw.trim() === '')) {
    return {}
  }
  return envelope && typeof raw === 'string'
    ? asRecord(parseHookPayloadForPrefetch(envelope, raw))
    : asRecord(raw)
}

function hookPaneKeyOf(body: unknown): string | undefined {
  const paneKey = asRecord(body)?.paneKey
  return typeof paneKey === 'string' && paneKey.trim() ? paneKey.trim() : undefined
}

export type AntigravityPrefetchOptions = {
  includeStopReply?: boolean
  maxWaitMs?: number
}

/** Reads off the event loop every Antigravity transcript field this hook's normalization would need (#55044). */
export async function prefetchAntigravityHookTranscriptReads(
  state: HookListenerState,
  body: unknown,
  reads: PrefetchedAntigravityTranscriptReads = createPrefetchedAntigravityTranscriptReads(),
  signal?: AbortSignal
): Promise<PrefetchedAntigravityTranscriptReads> {
  const paneKey = hookPaneKeyOf(body)
  const payload = hookPayloadOf(body)
  if (!paneKey || !payload) {
    return reads
  }
  const envelope = asRecord(body) ?? {}
  const eventName =
    readFirstString(envelope, ['hook_event_name', 'hookEventName', 'hook_type', 'hookType']) ??
    readFirstString(payload, ['hook_event_name', 'hookEventName'])
  if (eventName === ANTIGRAVITY_TUI_CONVERSATION_EVENT) {
    return reads
  }
  const conversationId = readFirstString(payload, ['conversationId', 'conversation_id'])
  const transcriptPath = readFirstString(payload, ['transcriptPath', 'transcript_path'])
  const wanted = () => !reads.closed && !signal?.aborted
  const slotOptions = { path: transcriptPath, signal, state }
  let resolvedOrigin: AntigravityTranscriptOrigin = 'unknown'
  if (transcriptPath) {
    let origin: AntigravityTranscriptOrigin | undefined =
      state.antigravityTranscriptCache.origins.get(transcriptPath)
    if (origin === undefined && wanted()) {
      const firstRecord = await readCoalescedOrigin(
        transcriptPath,
        paneKey,
        wanted,
        (keepReading) => readFirstTranscriptRecordAsync(transcriptPath, keepReading),
        undefined,
        slotOptions
      )
      origin = classifyAndCacheAntigravityTranscriptOrigin(state, transcriptPath, firstRecord)
    }
    resolvedOrigin = origin ?? 'unknown'
    reads.origins.set(transcriptPath, resolvedOrigin)
  }

  if (!wanted() || !eventName || !ANTIGRAVITY_STATUS_EVENTS.has(eventName)) {
    return reads
  }
  const incomingProcess = readHostVisibleProcess(
    readHookAgentProcess('antigravity', envelope.agentProcess)
  )
  const { existingWork, knownRootId, replaced } = resolveAntigravityActiveRoot(
    state,
    paneKey,
    incomingProcess
  )
  if (
    isAntigravityChildConversationHook(
      payload,
      conversationId,
      knownRootId,
      existingWork,
      resolvedOrigin
    )
  ) {
    return reads
  }
  if (conversationId && knownRootId && conversationId !== knownRootId) {
    const side = await probeAntigravitySideConversation({
      state,
      paneKey,
      knownRootId,
      conversationId,
      transcriptPath,
      agentProcess: envelope.agentProcess,
      wanted,
      signal
    })
    if (!wanted()) {
      return reads
    }
    if (side) {
      reads.sideConversationId = conversationId
      return reads
    }
  }
  if (!transcriptPath) {
    return reads
  }
  if (
    !replaced &&
    eventName !== 'PreInvocation' &&
    eventName !== 'Stop' &&
    state.antigravityCompletedTranscriptByPaneKey.get(paneKey) === transcriptPath
  ) {
    return reads
  }
  const needsPrompt =
    extractPromptText(payload).text.length === 0 &&
    (replaced || eventName === 'PreInvocation' || !state.lastPromptByPaneKey.get(paneKey))
  if (needsPrompt && wanted()) {
    const prompt = await readSerializedText(
      `prompt:${transcriptPath}`,
      paneKey,
      wanted,
      (keepReading) => readAntigravityUserPromptWithStatCache(state, transcriptPath, keepReading),
      undefined,
      slotOptions
    )
    reads.userPrompts.set(transcriptPath, prompt)
  }
  if (
    reads.stopReplies &&
    eventName === 'Stop' &&
    !isAntigravityStopStillBusy(payload) &&
    !(isAntigravityStopFailed(payload) && readString(payload, 'error')) &&
    !readString(payload, 'last_assistant_message') &&
    wanted()
  ) {
    const reply = await readSerializedText(
      `stop:${transcriptPath}`,
      paneKey,
      wanted,
      (keepReading) => readLastAssistantFromTranscriptAsync(transcriptPath, keepReading),
      undefined,
      slotOptions
    )
    reads.stopReplies.set(transcriptPath, reply)
  }
  return reads
}

/** Prefetches within a time bound; any read still pending afterwards stops at its next chunk and never blocks sync normalize. */
export async function prefetchAntigravityHookTranscriptReadsWithin(
  state: HookListenerState,
  body: unknown,
  options?: AntigravityPrefetchOptions,
  externalController?: AbortController
): Promise<PrefetchedAntigravityTranscriptReads> {
  const reads = createPrefetchedAntigravityTranscriptReads(options)
  const maxWaitMs = options?.maxWaitMs ?? HOOK_PREFETCH_MAX_MS
  if (maxWaitMs <= 0 || externalController?.signal.aborted) {
    reads.closed = true
    return reads
  }
  const paneKey = hookPaneKeyOf(body)
  const controller = externalController ?? new AbortController()
  const unregister = externalController
    ? undefined
    : registerAntigravityPrefetchController(state, paneKey, controller)
  try {
    await new Promise<void>((resolve) => {
      let settled = false
      const finish = (): void => {
        if (settled) {
          return
        }
        settled = true
        clearTimeout(timer)
        controller.signal.removeEventListener('abort', onAbort)
        reads.closed = true
        resolve()
      }
      const onAbort = (): void => {
        finish()
      }
      const timer = setTimeout(() => {
        reads.closed = true
        controller.abort()
        finish()
      }, maxWaitMs)
      timer.unref?.()
      controller.signal.addEventListener('abort', onAbort, { once: true })
      prefetchAntigravityHookTranscriptReads(state, body, reads, controller.signal).then(
        finish,
        finish
      )
    })
  } finally {
    reads.closed = true
    unregister?.()
  }
  return reads
}

/** Serializes Antigravity hook prefetches per pane in arrival order so a fast hook cannot overtake a slow transcript read. */
export class AntigravityHookTranscriptPrefetcher {
  private readonly tails = new Map<string, Promise<void>>()

  constructor(private readonly defaults?: Pick<AntigravityPrefetchOptions, 'maxWaitMs'>) {}

  /** Call `release` once the hook is normalized and applied. */
  async prefetch(
    state: HookListenerState,
    body: unknown,
    options?: AntigravityPrefetchOptions
  ): Promise<{ reads: PrefetchedAntigravityTranscriptReads; release: () => void }> {
    const key = hookPaneKeyOf(body)
    if (!key) {
      const reads = createPrefetchedAntigravityTranscriptReads(options)
      reads.closed = true
      return { reads, release: () => {} }
    }
    const maxWaitMs = options?.maxWaitMs ?? this.defaults?.maxWaitMs ?? HOOK_PREFETCH_MAX_MS
    const deadline = Date.now() + maxWaitMs
    // Register before waiting in FIFO so pane retirement or server stop cancels queued hooks before they open any file.
    const controller = new AbortController()
    const unregister = registerAntigravityPrefetchController(state, key, controller)
    const previous = this.tails.get(key)
    let release!: () => void
    const turn = new Promise<void>((resolve) => {
      release = () => {
        if (this.tails.get(key) === turn) {
          this.tails.delete(key)
        }
        resolve()
      }
    })
    this.tails.set(key, turn)
    try {
      await previous
      if (controller.signal.aborted) {
        const reads = createPrefetchedAntigravityTranscriptReads(options)
        reads.closed = true
        return { reads, release }
      }
      const remainingMs = Math.max(0, deadline - Date.now())
      const reads = await prefetchAntigravityHookTranscriptReadsWithin(
        state,
        body,
        { ...options, maxWaitMs: remainingMs },
        controller
      )
      return { reads, release }
    } catch (error) {
      release()
      throw error
    } finally {
      unregister()
    }
  }
}
