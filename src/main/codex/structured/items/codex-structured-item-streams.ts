import {
  AGENT_JOURNAL_THREAD_SCOPE,
  type AgentJournalRowAttribution
} from '#shared/agent-session/journal/agent-session-journal-types'
import { createAgentSessionDeltaCoalescer } from '../../../native-chat/agent-session-wire/publication/subscribers/agent-session-delta-coalescer'
import { StructuredAgentSessionLiveTextRows } from '../../../native-chat/agent-session-wire/journal-ingress/structured-agent-session-live-text-rows'
import {
  STREAMED_TEXT_CHECKPOINT_MIN_INTERVAL_MS,
  StreamedTextCheckpointTracker
} from '../../../native-chat/agent-session-wire/journal-ingress/streamed-text-checkpoint-gate'
import { CodexItemStreamRetention } from './codex-item-stream-retention'
import { bindCodexCheckpointLiveText, CodexClosedStreamRows } from './codex-kept-item-stream-text'
import { appendCodexItemAndPublish } from '../journal/codex-structured-journal-sink'
import { codexJournalItem } from './codex-structured-item-translation'
import { codexRunningStreamBody, codexShowsLiveText } from './codex-streamed-item-body'
import {
  CodexPendingPatchStore,
  codexStructuredItemKey,
  MAX_CODEX_ITEM_STREAM_PENDING_PATCH_BYTES,
  codexItemStreamState
} from './codex-structured-item-stream-bounds'
import {
  CODEX_ITEM_STREAM_TYPES,
  codexPatchChangeBytes,
  PATCH_UPDATED_METHOD,
  readCodexItemStreamRecord,
  readCodexItemStreamString,
  REASONING_PART_METHOD,
  TERMINAL_INTERACTION_METHOD
} from './codex-structured-item-stream-events'
import type {
  CodexItemStreamDeps,
  CodexItemStreamState,
  CodexStructuredItemStreamAdmission,
  CodexStructuredItemStreamHandleResult,
  CodexStructuredItemStreams
} from './codex-structured-item-stream-contracts'

export function createCodexStructuredItemStreams(
  deps: CodexItemStreamDeps
): CodexStructuredItemStreams {
  const states = new CodexItemStreamRetention()
  const pendingCheckpoints = new Set<string>()
  const closedRows = new CodexClosedStreamRows()
  // Resolve attribution on each append so later-discovered parents reach existing rows.
  const producers = new Map<string, { threadId: string; turnId: string | null }>()
  const attributionOf = (key: string): AgentJournalRowAttribution => {
    const producer = producers.get(key)
    return producer
      ? deps.attributionFor(producer.threadId, producer.turnId)
      : { turnScope: AGENT_JOURNAL_THREAD_SCOPE }
  }
  // Retain rejected patch snapshots for retry; they have no coalescer timer.
  const pendingPatches = new CodexPendingPatchStore()

  const forgetState = (key: string): void => {
    live.forget(key)
    coalescer.forget(key)
    tracker.forget(key)
    states.forget(key)
    pendingCheckpoints.delete(key)
    closedRows.forget(key)
    producers.delete(key)
    pendingPatches.delete(key)
  }

  const trimStates = (): void => {
    while (states.overCapacity) {
      const oldest = states.oldestEvictable()
      if (typeof oldest !== 'string') {
        break
      }
      const pending = coalescer.snapshot(oldest)
      if (pending && pending.text.length > 0 && !persist(oldest, pending.text, true)) {
        // Keep buffered output until its final checkpoint is accepted.
        break
      }
      forgetState(oldest)
    }
  }

  const append = (key: string, state: CodexItemStreamState, text: string): boolean => {
    const body = codexRunningStreamBody(state.item, text)
    const committed = codexShowsLiveText(state.item) ? live.committed(key) : undefined
    const observed = state.startedAt === undefined ? {} : { observedAt: state.startedAt }
    const options = { ...attributionOf(key), ...observed }
    if (!body) {
      return true
    }
    const admission = appendCodexItemAndPublish(deps.sink, state.identity, body, options, committed)
    const producer = producers.get(key)
    if (admission.accepted && producer) {
      deps.onPersisted?.(producer.threadId, state.item.id)
    }
    return admission.accepted
  }
  const isText = (key: string): boolean => codexShowsLiveText(states.get(key)?.item)
  // Commands lack ephemeral live-text delivery; cap their unsaved age to 2 s so output stays responsive.
  const maxDirtyAge = (key: string): number | undefined =>
    isText(key) ? undefined : STREAMED_TEXT_CHECKPOINT_MIN_INTERVAL_MS

  const tracker = new StreamedTextCheckpointTracker({
    schedule: deps.schedule,
    now: deps.now,
    onDue: (key) => {
      const text = states.get(key) ? coalescer.snapshot(key)?.text : undefined
      if (
        text !== undefined &&
        tracker.shouldPersist(key, text.length, maxDirtyAge(key)) &&
        persist(key, text, true)
      ) {
        coalescer.markFlushed(key)
      }
    }
  })

  const persist = (key: string, text: string, force: boolean): boolean => {
    if (!force && !tracker.shouldPersist(key, text.length, maxDirtyAge(key))) {
      return true
    }
    const state = states.get(key)
    if (!state || !append(key, state, text)) {
      return false
    }
    tracker.markPersisted(key, text.length)
    pendingCheckpoints.delete(key)
    return true
  }

  const coalescer = createAgentSessionDeltaCoalescer({
    windowMs: deps.coalesceMs,
    maxRetainedBytes: deps.maxRetainedBytes,
    maxTotalRetainedBytes: deps.maxTotalRetainedBytes,
    isProtected: (key) => states.isPersistent(key),
    schedule: deps.schedule,
    // Below the gate only a live publication is due, which reads text only for a viewer.
    shouldEmit: (key, textLength) => {
      const save = tracker.shouldPersist(key, textLength, maxDirtyAge(key))
      if (!save && isText(key)) {
        live.publish()
      }
      return save
    },
    emit: (key, text) => persist(key, text, false),
    onEvict: (key, text) => persist(key, text, true)
  })

  const releaseLiveText = bindCodexCheckpointLiveText(deps.sink, coalescer, tracker.lengths, () =>
    flush()
  )
  const live = new StructuredAgentSessionLiveTextRows(
    deps.sink,
    (key, maxLength) => (isText(key) ? coalescer.textWithin(key, maxLength) : undefined),
    (key, text) => codexRunningStreamBody(states.get(key)?.item, text),
    coalescer.streamOf
  )

  const ensureState = (
    threadId: string,
    itemId: string,
    type: string,
    params: unknown
  ): CodexItemStreamState => {
    const key = codexStructuredItemKey(threadId, itemId)
    const existing = states.get(key)
    if (existing) {
      return existing
    }
    const item = { type, id: itemId }
    const turnId = deps.turnIdFor(threadId, params)
    const state = { item, identity: deps.identityFor(threadId, turnId, item) }
    states.retain(key, state)
    producers.set(key, { threadId, turnId })
    trimStates()
    return state
  }

  const flush = (threadId?: string): boolean => {
    let flushed = coalescer.flushAll()
    for (const key of pendingCheckpoints) {
      // flushAll already placed every stream's first row; re-saving other threads would bypass their cadence.
      if (threadId !== undefined && producers.get(key)?.threadId !== threadId) {
        continue
      }
      const snapshot = coalescer.snapshot(key)
      if (snapshot && tracker.lengths.get(key) !== snapshot.text.length) {
        flushed = persist(key, snapshot.text, true) && flushed
      } else {
        pendingCheckpoints.delete(key)
      }
    }
    for (const key of pendingPatches.keys()) {
      flushed = flushPatch(key).accepted && flushed
    }
    return flushed
  }

  const flushPatch = (key: string): CodexStructuredItemStreamAdmission => {
    const pending = pendingPatches.get(key)
    if (!pending) {
      return { accepted: true }
    }
    const admission = appendCodexItemAndPublish(
      deps.sink,
      pending.identity,
      pending.body,
      attributionOf(key)
    )
    if (!admission.accepted) {
      return admission
    }
    pendingPatches.delete(key)
    return { accepted: true }
  }

  const ADMITTED: CodexStructuredItemStreamHandleResult = {
    handled: true,
    admission: { accepted: true }
  }
  const BACKPRESSURED: CodexStructuredItemStreamHandleResult = {
    handled: true,
    admission: { accepted: false, reason: 'backpressure' }
  }

  return {
    get persistentCount() {
      return states.persistentSize
    },
    track: (threadId, turnId, item, identity, startedAt) => {
      const key = codexStructuredItemKey(threadId, item.id)
      // A start (also one replayed after a reattach) rebuilds its row whole, not onto seeded output.
      if (startedAt !== undefined) {
        forgetState(key)
      }
      states.retain(key, codexItemStreamState(item, identity, startedAt))
      producers.set(key, { threadId, turnId })
      trimStates()
    },
    handle: (threadId, method, params, observedAt) => {
      const paramsRecord = readCodexItemStreamRecord(params)
      const itemId = readCodexItemStreamString(paramsRecord, 'itemId')
      if (method === PATCH_UPDATED_METHOD) {
        if (!itemId || !Array.isArray(paramsRecord.changes)) {
          return ADMITTED
        }
        if (
          codexPatchChangeBytes(paramsRecord.changes) > MAX_CODEX_ITEM_STREAM_PENDING_PATCH_BYTES
        ) {
          return BACKPRESSURED
        }
        const key = codexStructuredItemKey(threadId, itemId)
        const streamFlushed = coalescer.flush(key)
        const state = ensureState(threadId, itemId, 'fileChange', params)
        state.item = { ...state.item, changes: paramsRecord.changes }
        const translated = codexJournalItem(state.item)
        if (translated.body) {
          if (!pendingPatches.put(key, { identity: state.identity, body: translated.body })) {
            return BACKPRESSURED
          }
          if (streamFlushed) {
            const admission = flushPatch(key)
            if (!admission.accepted) {
              return { handled: true, admission }
            }
          }
        }
        return ADMITTED
      }
      if (method === TERMINAL_INTERACTION_METHOD) {
        return ADMITTED
      }
      const type = CODEX_ITEM_STREAM_TYPES[method as keyof typeof CODEX_ITEM_STREAM_TYPES]
      if (!type && method !== REASONING_PART_METHOD) {
        return { handled: false, admission: { accepted: true } }
      }
      if (!itemId) {
        return ADMITTED
      }
      const key = codexStructuredItemKey(threadId, itemId)
      if (closedRows.has(key)) {
        return ADMITTED
      }
      const state = ensureState(threadId, itemId, type ?? 'reasoning', params)
      const delta = method === REASONING_PART_METHOD ? '\n' : paramsRecord.delta
      if (typeof delta === 'string') {
        if (state.item.type === 'reasoning' && state.startedAt === undefined && /\S/.test(delta)) {
          state.startedAt = observedAt
        }
        pendingCheckpoints.add(key)
        tracker.noteDirty(key)
        if (!coalescer.append(key, delta)) {
          return BACKPRESSURED
        }
      }
      return ADMITTED
    },
    end: (threadId, itemId) => {
      const key = codexStructuredItemKey(threadId, itemId)
      forgetState(key)
      closedRows.end(key)
    },
    heldOutput: (threadId, itemId) =>
      closedRows.heldOutput(codexStructuredItemKey(threadId, itemId)),
    seedText: (threadId, itemId, output) => {
      const key = codexStructuredItemKey(threadId, itemId)
      closedRows.seed(key, output, states.get(key) !== undefined, coalescer, tracker.lengths)
    },
    forget: (threadId, itemId) => forgetState(codexStructuredItemKey(threadId, itemId)),
    flush,
    dispose: () => {
      releaseLiveText?.()
      live.dispose()
      coalescer.dispose()
      tracker.dispose()
      states.clear()
      pendingCheckpoints.clear()
      closedRows.clear()
      producers.clear()
      pendingPatches.clear()
    },
    identity: (threadId, itemId) => states.get(codexStructuredItemKey(threadId, itemId))?.identity,
    snapshot: (threadId, itemId) => coalescer.snapshot(codexStructuredItemKey(threadId, itemId))
  }
}
