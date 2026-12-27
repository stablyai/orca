import { agentJournalLinkageFields } from '../../../../shared/agent-session/journal/agent-session-journal-producer'
import type { AgentJournalItemIdentity } from '../../../../shared/agent-session/journal/agent-session-journal-identity'
import { agentJournalItemKey } from '../../../../shared/agent-session/journal/agent-session-journal-item-key'
import type { AgentJournalItemBody } from '../../../../shared/agent-session/journal/agent-session-journal-types'
import type {
  StructuredAgentSessionAppendOptions,
  StructuredAgentSessionEventSink,
  StructuredAgentSessionItemCommitted
} from '../../../native-chat/agent-session-wire/journal-ingress/structured-agent-session-event-sink'
import { StructuredAgentSessionLiveTextRows } from '../../../native-chat/agent-session-wire/journal-ingress/structured-agent-session-live-text-rows'
import {
  createAgentSessionDeltaCoalescer,
  type AgentSessionDeltaCoalescerDeps
} from '../../../native-chat/agent-session-wire/publication/subscribers/agent-session-delta-coalescer'
import { StreamedTextCheckpointTracker } from '../../../native-chat/agent-session-wire/journal-ingress/streamed-text-checkpoint-gate'
import type { ClaudeSubagentLinkageSource } from '../../subagents/claude-subagent-linkage'

export type ClaudeStreamedTextCheckpointDeps = {
  /** Rewrite accumulated text; ended marks the last write when no final frame will arrive. */
  persist: (
    identity: AgentJournalItemIdentity,
    text: string,
    options: StructuredAgentSessionAppendOptions,
    ended?: ClaudeStreamedBlockEnd,
    onCommitted?: StructuredAgentSessionItemCommitted
  ) => void
  /** Shows unsaved text over the saved row between saves. */
  sink: Pick<StructuredAgentSessionEventSink, 'bindLiveText' | 'publishLiveText'>
  /** The running row's body for streamed text. */
  liveBody: (text: string) => AgentJournalItemBody | null
  producer: ClaudeSubagentLinkageSource
  coalesceMs?: number
  schedule?: AgentSessionDeltaCoalescerDeps['schedule']
  now?: () => number
}

/** Host time of completion or interruption. */
export type ClaudeStreamedBlockEnd = { completedAt?: number }

export type ClaudeStreamedTextCheckpoints = {
  /** Show text every coalescing window; save on growth, quiet and lifecycle ends, never per window. */
  append: (
    identity: AgentJournalItemIdentity,
    text: string,
    parentToolUseId?: string | null
  ) => void
  flush: () => void
  /** Correct provisional producers even for blocks that stopped receiving checkpoints. */
  reattribute: () => void
  forget: (key: string) => void
  latest: (key: string) => string | undefined
  /** End matching rows whose final frames will never arrive; discard empty blocks. */
  finish: (ended: ClaudeStreamedBlockEnd, only?: (key: string) => boolean) => void
  /** End root rows only; a subagent's streams continue. */
  finishRoot: (ended: ClaudeStreamedBlockEnd) => void
  /** Flush before settling; discard retained blocks so interrupted turns cannot accumulate text. */
  settle: () => void
  readonly pending: number
  /** Some appended text isn't saved yet, so a relay ack must save it before releasing its lines. */
  readonly unsaved: boolean
  dispose: () => void
}

function sameLinkage(
  left: StructuredAgentSessionAppendOptions,
  right: StructuredAgentSessionAppendOptions
): boolean {
  return (
    left.agentId === right.agentId &&
    left.parentAgentId === right.parentAgentId &&
    left.providerParentRef === right.providerParentRef &&
    left.producerKind === right.producerKind &&
    left.attempt === right.attempt
  )
}

export function createClaudeStreamedTextCheckpoints(
  deps: ClaudeStreamedTextCheckpointDeps
): ClaudeStreamedTextCheckpoints {
  const identities = new Map<string, AgentJournalItemIdentity>()
  const keyOf = new WeakMap<AgentJournalItemIdentity, string>()
  /** Retain producer scope because persist has no frame to read. */
  const scopes = new Map<string, string | null>()
  /** Last written linkage, used only to skip revisions that change nothing. */
  const writtenLinkage = new Map<string, StructuredAgentSessionAppendOptions>()
  const latestText = new Map<string, string>()
  const unsaved = new Set<string>()
  const tracker = new StreamedTextCheckpointTracker({
    schedule: deps.schedule,
    now: deps.now,
    onDue: (key) => {
      const text = coalescer.snapshot(key)?.text ?? latestText.get(key)
      if (text !== undefined && identities.has(key) && tracker.shouldPersist(key, text.length)) {
        persist(key, text, true)
        coalescer.markFlushed(key)
      }
    }
  })

  /** Resolve each checkpoint afresh; later announcements revise provisional producers on the same row. */
  const producerOptions = (key: string): StructuredAgentSessionAppendOptions => {
    const scope = scopes.get(key) ?? null
    if (scope === null) {
      return {}
    }
    return agentJournalLinkageFields(deps.producer.settledLinkageFor(scope).linkage)
  }

  const persist = (key: string, text: string, force: boolean): void => {
    latestText.set(key, text)
    if (!force && !tracker.shouldPersist(key, text.length)) {
      live.publish()
      return
    }
    const identity = identities.get(key)
    if (!identity) {
      return
    }
    const options = producerOptions(key)
    tracker.markPersisted(key, text.length)
    writtenLinkage.set(key, options)
    // Emitted and flushed text is the block's whole text so far.
    unsaved.delete(key)
    deps.persist(identity, text, options, undefined, live.committed(key))
  }

  const coalescer = createAgentSessionDeltaCoalescer({
    ...(deps.coalesceMs === undefined ? {} : { windowMs: deps.coalesceMs }),
    ...(deps.schedule ? { schedule: deps.schedule } : {}),
    shouldEmit: (key, textLength) => {
      const save = tracker.shouldPersist(key, textLength)
      if (!save) {
        live.publish()
      }
      return save
    },
    emit: (key, text) => persist(key, text, false),
    onEvict: (key, text) => persist(key, text, true)
  })

  const live = new StructuredAgentSessionLiveTextRows(
    deps.sink,
    coalescer.textWithin,
    (_key, text) => deps.liveBody(text),
    coalescer.streamOf
  )

  const flush = (): void => {
    coalescer.flushAll()
    for (const key of unsaved) {
      const text = coalescer.snapshot(key)?.text ?? latestText.get(key)
      if (text !== undefined && tracker.lengths.get(key) !== text.length) {
        persist(key, text, true)
        coalescer.markFlushed(key)
      } else {
        unsaved.delete(key)
      }
    }
  }

  const drop = (key: string): void => {
    live.forget(key)
    coalescer.forget(key)
    tracker.forget(key)
    identities.delete(key)
    scopes.delete(key)
    writtenLinkage.delete(key)
    latestText.delete(key)
    unsaved.delete(key)
  }

  const finish = (ended: ClaudeStreamedBlockEnd, only?: (key: string) => boolean): void => {
    for (const [key, identity] of identities) {
      if (only && !only(key)) {
        continue
      }
      const text = coalescer.snapshot(key)?.text ?? latestText.get(key)
      if (text !== undefined) {
        deps.persist(identity, text, producerOptions(key), ended)
      }
      drop(key)
    }
  }

  return {
    append: (identity, text, parentToolUseId = null) => {
      // A block's identity is one object for all its deltas, so its key is built once.
      let key = keyOf.get(identity)
      if (key === undefined) {
        key = agentJournalItemKey(identity)
        keyOf.set(identity, key)
      }
      identities.set(key, identity)
      scopes.set(key, parentToolUseId)
      unsaved.add(key)
      tracker.noteDirty(key)
      coalescer.append(key, text)
    },
    flush,
    reattribute: () => {
      for (const [key, identity] of identities) {
        const text = latestText.get(key)
        if (text === undefined) {
          continue
        }
        const options = producerOptions(key)
        const written = writtenLinkage.get(key)
        if (written && sameLinkage(written, options)) {
          continue
        }
        writtenLinkage.set(key, options)
        deps.persist(identity, text, options, undefined, live.committed(key))
      }
    },
    forget: drop,
    latest: (key) => coalescer.snapshot(key)?.text ?? latestText.get(key),
    finishRoot: (ended) => finish(ended, (key) => scopes.get(key) === null),
    finish,
    settle: () => {
      for (const key of identities.keys()) {
        drop(key)
      }
    },
    get pending() {
      return identities.size
    },
    get unsaved() {
      return unsaved.size > 0
    },
    dispose: () => {
      live.dispose()
      coalescer.dispose()
      tracker.dispose()
      identities.clear()
      scopes.clear()
      writtenLinkage.clear()
      latestText.clear()
      unsaved.clear()
    }
  }
}

/**
 * A relay ack's save must cover text the checkpoints still hold. The daemon's forced ack asks
 * `has`, then flushes in the same task; every other barrier (a subagent row, a prompt) flushes too,
 * but rewriting a block's whole text there would multiply writes as it grows, so only a flush that
 * follows a `has` that found unsaved text in the same task saves it.
 */
export function bindClaudeUnsavedText(
  sink: Pick<StructuredAgentSessionEventSink, 'bindLiveText'>,
  streams: readonly Pick<ClaudeStreamedTextCheckpoints, 'unsaved' | 'flush'>[]
): () => void {
  let asked = false
  return (
    sink.bindLiveText?.({
      read: () => [],
      has: () => {
        const unsaved = streams.some((stream) => stream.unsaved)
        if (unsaved && !asked) {
          asked = true
          setImmediate(() => {
            asked = false
          })
        }
        return unsaved
      },
      flush: () => {
        if (asked) {
          asked = false
          streams.forEach((stream) => stream.flush())
        }
      }
    }) ?? (() => {})
  )
}
