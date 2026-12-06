import { createClaudeTranscriptRowProjection } from '../claude-transcript-row-projection'
import {
  agentJournalItemKey,
  parseAgentJournalItemKey
} from '../../../shared/agent-session/journal/agent-session-journal-item-key'
import {
  AGENT_JOURNAL_THREAD_SCOPE,
  type AgentJournalItemBody
} from '../../../shared/agent-session/journal/agent-session-journal-types'
import type { AgentJournalItemIdentity } from '../../../shared/agent-session/journal/agent-session-journal-identity'
import type { AgentJournalTurnScope } from '../../../shared/agent-session/journal/agent-session-journal-turn-scope'
import '../../native-chat/agent-session-journal/writing/journal-row-builders'
import type { journalLifecycleItemMutation } from '../../native-chat/agent-session-journal/writing/journal-lifecycle-mutation'
import {
  HISTORY_CATCH_UP_MAX_OPERATIONS,
  type HistoryCatchUpPlan
} from '../../native-chat/agent-session-wire/acquisition/structured-agent-session-history-catch-up'
import { LEGACY_IMPORT_BLOCK_LIMITS } from '../../native-chat/agent-session-journal/history-import/journal-legacy-import'
import { legacyItemBody } from '../../native-chat/agent-session-journal/history-import/journal-replacement-items'
import type {
  StructuredAgentSessionEventSink,
  StructuredAgentSessionItemAppendOptions
} from '../../native-chat/agent-session-wire/journal-ingress/structured-agent-session-event-sink'
import {
  claudeRecord,
  claudeText,
  claudeToolIdentity,
  claudeToolResults,
  claudeToolUses,
  readClaudeMessageEnvelope
} from '../structured/journal/claude-structured-item-translation'
import { createClaudeImportAssistantIdentityResolver } from './claude-reused-message-ids'
import { createClaudeJournalTranslator } from '../structured/journal/claude-structured-journal-translation'
import type { ClaudeTranscriptItemReader } from './claude-transcript-item-reader'
import {
  createClaudeRunningTurnTracker,
  type ClaudeTranscriptTurnEnd
} from './claude-transcript-turn-end'
import { idleClaudeJournalTurn } from '../structured/turns/claude-session-state-turn-over'
import { claudeTranscriptPrompt } from './claude-transcript-prompt'
import { claudeTranscriptImportBatches } from './claude-transcript-import-batches'
import { claudeTranscriptRowFrame } from './claude-local-command-reply'
import {
  createTranscriptCompactionRecovery,
  isRecoverableClaudeBoundary
} from './claude-transcript-compaction-recovery'

export function createClaudeTranscriptImportPlan(input: {
  sessionId: string
  providerSessionId: string
  epoch: string
  items: ClaudeTranscriptItemReader
  /** Whether the divider reads as rewound; null when the chat holds nothing for one to follow. */
  rewound: boolean | null
  check: () => void
  /** The chat's running turn this import may end; `prompted` when every row read follows its prompt. */
  runningTurn?: { itemId: string; userItemId?: string; prompted: boolean }
  /** Message ids already known reused before rows are restored (e.g. from `throughMessage`). */
  initialReusedIds?: Iterable<string>
  /** The stopping leaf row before the tail, observed so repeats across the leaf are caught. */
  leafRow?: Record<string, unknown>
  /** True when scanning from the conversation's first prompt (first-turn recovery). */
  fromConversationStart?: boolean
  /** True when the tail starts strictly after a saved message leaf (not a `throughMessage` replay). */
  afterSavedLeaf?: boolean
  /** Verified `throughMessage` anchor id so later rows under other ids cannot claim earlier blocks. */
  throughMessage?: string
}) {
  const mutations = new Map<string, ReturnType<typeof journalLifecycleItemMutation>>()
  const { saved, localPrompt, scopeOf, promptScope, dependencies, load } = input.items
  const aliases = new Map<string, AgentJournalItemIdentity>()
  const assistantIdentities = createClaudeImportAssistantIdentityResolver({
    ...input,
    saved,
    fromConversationStart: input.fromConversationStart === true
  })
  let sourceObservedAt: number | undefined
  let workAt: number | undefined
  const compactions = createTranscriptCompactionRecovery()
  const running = input.runningTurn
  // Only rows after the running turn's own prompt can end it, never an earlier turn's trailing end.
  const tracker = createClaudeRunningTurnTracker(running?.prompted === true)
  if (running?.prompted) {
    saved(running.itemId)
  }
  let historicalScope: AgentJournalTurnScope | null =
    running?.prompted === true ? { kind: 'turn', turnItemId: running.itemId } : null
  const matchSource = (identities: AgentJournalItemIdentity[]) => {
    const matches = identities.flatMap((identity) => saved(agentJournalItemKey(identity)) ?? [])
    if (new Set(matches.map((item) => item.itemId)).size > 1) {
      throw new Error('ambiguous-history-identity')
    }
    const item = matches[0]
    const identity = item ? parseAgentJournalItemKey(item.itemId) : identities[0]
    if (!identity) {
      throw new Error('unknown-history-identity')
    }
    for (const candidate of identities) {
      aliases.set(agentJournalItemKey(candidate), identity)
    }
    if (item) {
      compactions.sawSavedHistory()
      const scope = scopeOf(item)
      historicalScope = scope.kind === 'unknown' ? null : scope
    }
  }
  const apply = createClaudeTranscriptRowProjection({
    mutations,
    saved,
    scopeOf,
    check: input.check
  })
  const pending: Parameters<typeof apply>[] = []
  const append = (
    rawIdentity: AgentJournalItemIdentity,
    body: AgentJournalItemBody,
    options: StructuredAgentSessionItemAppendOptions
  ) => {
    const identity = aliases.get(agentJournalItemKey(rawIdentity)) ?? rawIdentity
    compactions.proposed(agentJournalItemKey(identity), body)
    pending.push([identity, body, options, historicalScope, sourceObservedAt, workAt])
    if (pending.length > HISTORY_CATCH_UP_MAX_OPERATIONS) {
      throw new Error('too-large')
    }
    return { accepted: true } as const
  }
  const flushAppends = async () => {
    if (!pending.length) {
      return
    }
    await load(pending.map(([identity]) => agentJournalItemKey(identity)))
    input.check()
    for (const args of pending) {
      apply(...args)
    }
    pending.length = 0
  }
  const sink: StructuredAgentSessionEventSink = {
    appendItem: append,
    tryAppendItem: append,
    appendTombstone: () => {
      throw new Error('unexpected-history-tombstone')
    },
    publish: () => {},
    tryPublish: () => ({ accepted: true })
  }
  const translator = createClaudeJournalTranslator({
    sink,
    fallbackIdPrefix: `history:${input.providerSessionId}`
  })
  const idle = (observedAt = workAt) => {
    workAt = observedAt
    idleClaudeJournalTurn(translator, input.sessionId, input.providerSessionId, observedAt)
    historicalScope = null
    compactions.turnEnded()
    workAt = undefined
  }
  const uuids: string[] = []
  return {
    restore: async (row: Record<string, unknown>) => {
      try {
        input.check()
        assistantIdentities.observe(row)
        const frame = claudeTranscriptRowFrame(row)
        if (!frame) {
          return
        }
        const envelope = readClaudeMessageEnvelope(frame)
        const queued = row.type === 'attachment'
        // The tail reader keeps only rows that carry one.
        const uuid = String(row.uuid)
        const parsedAt = typeof row.timestamp === 'string' ? Date.parse(row.timestamp) : Number.NaN
        sourceObservedAt = Number.isFinite(parsedAt) && parsedAt > 0 ? parsedAt : undefined
        const boundary = isRecoverableClaudeBoundary(row)
        const mainChain = row.isSidechain !== true
        if (!envelope && !queued && !boundary) {
          if (row.type === 'system' && row.subtype === 'turn_duration') {
            if (mainChain) {
              tracker.onTurnDuration(row, sourceObservedAt)
            }
            idle(sourceObservedAt)
          }
          return
        }
        if (envelope?.role === 'assistant') {
          const scope =
            historicalScope?.kind === 'turn' ? historicalScope : translator.currentTurnScope()
          const activeTurnId =
            scope.kind === 'turn' && (scope === historicalScope || mutations.has(scope.turnItemId))
              ? scope.turnItemId
              : null
          matchSource(assistantIdentities.resolve(envelope, row, activeTurnId))
        }
        if (envelope) {
          for (const tool of claudeToolUses(envelope)) {
            matchSource([claudeToolIdentity(envelope.sessionId, tool.id)])
          }
          for (const result of claudeToolResults(envelope)) {
            matchSource([claudeToolIdentity(envelope.sessionId, result.toolUseId)])
          }
        }
        const { decoded, ignored, internalTurnStart, hasWork } = claudeTranscriptPrompt(
          row,
          envelope,
          input.providerSessionId
        )
        if (ignored) {
          return
        }
        uuids.push(uuid)
        if (!decoded) {
          if (mainChain) {
            if (internalTurnStart) {
              // A provider-owned cycle separates turns; its rows cannot complete the user turn.
              tracker.setInTurn(false)
            } else {
              // Anything Claude does after an end (such as a tool result) reopens it.
              tracker.onRow(row, sourceObservedAt, true)
            }
          }
          if (hasWork && sourceObservedAt !== undefined) {
            workAt = Math.max(workAt ?? sourceObservedAt, sourceObservedAt)
          }
          if (hasWork || envelope?.role === 'assistant' || boundary) {
            translator.handle({
              type: 'message',
              sessionId: input.sessionId,
              message: frame,
              ...(sourceObservedAt === undefined ? {} : { observedAt: sourceObservedAt })
            })
          }
          // A hidden physical prompt still separates turns; caller-owned results settle first.
          if (internalTurnStart) {
            idle()
            historicalScope = null
            assistantIdentities.onPrompt(false)
          }
          return
        }
        // Folded input stays in the ongoing turn; a physical opener also settles its predecessor.
        if (queued) {
          if (mainChain) {
            tracker.onRow(row, sourceObservedAt, false)
          }
        } else {
          idle()
        }
        const sourceUuid = queued ? claudeText(claudeRecord(row.attachment)?.source_uuid) : null
        const identity: AgentJournalItemIdentity = {
          provider: 'claude',
          sessionId: input.providerSessionId,
          uuid: sourceUuid ?? decoded.id
        }
        const existing = saved(agentJournalItemKey(identity)) ?? localPrompt(identity.uuid)
        const scope = existing ? promptScope(existing, queued) : undefined
        if (!queued && mainChain) {
          tracker.setInTurn(
            !!running &&
              !!existing &&
              (existing.itemId === running.userItemId ||
                (scope?.kind === 'turn' && scope.turnItemId === running.itemId))
          )
        }
        if (!queued) {
          assistantIdentities.onPrompt(!existing || scope !== undefined)
        }
        if (existing) {
          compactions.sawSavedHistory()
          historicalScope = queued ? (scope ?? historicalScope) : (scope ?? null)
          return
        }
        const into = historicalScope ?? translator.currentTurnScope()
        append(identity, legacyItemBody(decoded, LEGACY_IMPORT_BLOCK_LIMITS), {
          turnScope: queued
            ? into.kind === 'turn'
              ? into
              : { kind: 'unknown' }
            : AGENT_JOURNAL_THREAD_SCOPE
        })
        if (envelope && decoded.role === 'user') {
          translator.handle({
            type: 'message',
            sessionId: input.sessionId,
            message: frame,
            startsTurn: true,
            ...(sourceObservedAt === undefined ? {} : { observedAt: sourceObservedAt })
          })
        }
      } finally {
        await flushAppends()
      }
    },
    finish: async (): Promise<HistoryCatchUpPlan[] | null> => {
      input.check()
      idle()
      translator.flush()
      await flushAppends()
      compactions.withdrawStale(mutations, saved)
      return await claudeTranscriptImportBatches({
        rows: [...mutations.values()],
        saved,
        dependencies,
        rewound: input.rewound,
        sessionId: input.sessionId,
        epoch: input.epoch,
        providerSessionId: input.providerSessionId,
        uuids,
        check: input.check
      })
    },
    /** Where the running turn ended in the rows read, if it did. */
    runningTurnEnd: (): ClaudeTranscriptTurnEnd | null => tracker.end(),
    dispose: () => translator.dispose()
  }
}
