import { createClaudeTranscriptRowProjection } from '../claude-transcript-row-projection'
import {
  agentJournalItemKey,
  parseAgentJournalItemKey
} from '#shared/agent-session/journal/agent-session-journal-item-key'
import {
  AGENT_JOURNAL_THREAD_SCOPE,
  type AgentJournalItemBody
} from '#shared/agent-session/journal/agent-session-journal-types'
import type { AgentJournalItemIdentity } from '#shared/agent-session/journal/agent-session-journal-identity'
import type { AgentJournalTurnScope } from '#shared/agent-session/journal/agent-session-journal-turn-scope'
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
import {
  claudeTranscriptAssistantIdentities,
  createClaudeReusedMessageIdObserver,
  isSavedClaudeReply,
  type ClaudeReusedMessageIds
} from './claude-reused-message-ids'
import { createClaudeJournalTranslator } from '../structured/journal/claude-structured-journal-translation'
import { claudeCompactionIdentity } from '../structured/journal/claude-journal-compactions'
import type { ClaudeTranscriptItemReader } from './claude-transcript-item-reader'
import {
  createClaudeRunningTurnTracker,
  type ClaudeTranscriptTurnEnd
} from './claude-transcript-turn-end'
import { idleClaudeJournalTurn } from '../structured/turns/claude-session-state-turn-over'
import { isClaudeDeliveredTurnStart } from './claude-delivered-message'
import { claudeTranscriptPrompt } from './claude-transcript-prompt'
import { claudeInterruptedMessageId } from '../../native-chat/transcript-decoding/transcript-turn-markers'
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
  /** Known from rows before the first one restored; otherwise read from the restored rows. */
  reusedIds?: ClaudeReusedMessageIds
  /** Whether the divider reads as rewound; null when the chat holds nothing for one to follow. */
  rewound: boolean | null
  check: () => void
  /** The chat's running turn this import may end; `prompted` when every row read follows its prompt. */
  runningTurn?: { itemId: string; userItemId?: string; prompted?: boolean }
  externalAuth?: () => boolean
}) {
  const mutations = new Map<string, ReturnType<typeof journalLifecycleItemMutation>>()
  const { saved, peek, localPrompt, scopeOf, promptScope, dependencies, load } = input.items
  const aliases = new Map<string, AgentJournalItemIdentity>()
  const observedIds = createClaudeReusedMessageIdObserver()
  const reusedIds = input.reusedIds ?? observedIds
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
    fallbackIdPrefix: `history:${input.providerSessionId}`,
    ...(input.externalAuth ? { externalAuth: input.externalAuth } : {})
  })
  /** The current turn's calls still waiting for a result. */
  const openCalls = new Set<string>()
  /** The current turn's prompt came from this import, so the chat holds none of its replies. */
  let promptAdded = false
  const idle = (observedAt = workAt) => {
    openCalls.clear()
    promptAdded = false
    workAt = observedAt
    idleClaudeJournalTurn(translator, input.sessionId, input.providerSessionId, observedAt)
    historicalScope = null
    compactions.turnEnded()
    workAt = undefined
  }
  const uuids: string[] = []
  let compacted = false
  return {
    restore: async (row: Record<string, unknown>) => {
      try {
        input.check()
        observedIds.observe(row)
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
        // Any trigger, even where no row is recovered: the agent lost what it held either way.
        const compaction = mainChain && claudeCompactionIdentity(frame)
        if (compaction && !saved(agentJournalItemKey(compaction))) {
          compacted = true
        }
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
          const { source, frame: own } = claudeTranscriptAssistantIdentities(envelope, row)
          const block = source && peek(agentJournalItemKey(source))
          const reused = envelope.messageId !== null && reusedIds.has(envelope.messageId)
          // A saved frame row is this reply's alone; its id's source block can be another reply's.
          const named =
            !saved(agentJournalItemKey(own)) &&
            (block
              ? !(reused && promptAdded) &&
                isSavedClaudeReply(block.body, envelope, reused || promptAdded)
              : !reused)
          matchSource(source && named ? [source, own] : [own])
        }
        if (envelope) {
          // Either ends the turn, even where a call's result was never saved.
          if (
            mainChain &&
            (['end_turn', 'stop_sequence'].includes(
              String(claudeRecord(row.message)?.stop_reason)
            ) ||
              claudeInterruptedMessageId(row) !== undefined)
          ) {
            openCalls.clear()
          }
          for (const tool of claudeToolUses(envelope)) {
            matchSource([claudeToolIdentity(envelope.sessionId, tool.id)])
            if (mainChain) {
              openCalls.add(tool.id)
            }
          }
          for (const result of claudeToolResults(envelope)) {
            matchSource([claudeToolIdentity(envelope.sessionId, result.toolUseId)])
            openCalls.delete(result.toolUseId)
          }
        }
        const prompt = claudeTranscriptPrompt(row, envelope, input.providerSessionId)
        // One that arrives while Claude waits on a call joins the turn under way.
        const delivered = openCalls.size === 0 && isClaudeDeliveredTurnStart(row)
        const internalTurnStart = delivered || prompt.internalTurnStart
        const decoded = delivered ? null : prompt.decoded
        const ignored = !delivered && prompt.ignored
        const { hasWork, continuesTurn, imageOnlyPrompt } = prompt
        if (ignored) {
          return
        }
        uuids.push(uuid)
        if (!decoded && !imageOnlyPrompt) {
          if (mainChain) {
            if (internalTurnStart) {
              // A provider-owned cycle separates turns; its rows cannot complete the user turn.
              tracker.setInTurn(false)
            } else {
              // Anything Claude does after an end (such as a tool result) reopens it.
              tracker.onRow(row, sourceObservedAt, true, frame)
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
          }
          if (delivered) {
            // A usage limit bars late output from reopening its turn; a delivery's answer is not late.
            translator.turnCycle.allowReopen()
          }
          return
        }
        // Folded input stays in the ongoing turn; a physical opener also settles its predecessor.
        if (continuesTurn) {
          if (mainChain) {
            tracker.onRow(row, sourceObservedAt, false, frame)
          }
        } else {
          idle()
        }
        const sourceUuid = queued ? claudeText(claudeRecord(row.attachment)?.source_uuid) : null
        const identity: AgentJournalItemIdentity = {
          provider: 'claude',
          sessionId: input.providerSessionId,
          uuid: sourceUuid ?? uuid
        }
        const existing = saved(agentJournalItemKey(identity)) ?? localPrompt(identity.uuid)
        const scope = existing ? promptScope(existing, continuesTurn) : undefined
        if (!continuesTurn && mainChain) {
          tracker.setInTurn(
            !!running &&
              !!existing &&
              (existing.itemId === running.userItemId ||
                (scope?.kind === 'turn' && scope.turnItemId === running.itemId))
          )
        }
        if (existing) {
          compactions.sawSavedHistory()
          historicalScope = scope ?? historicalScope
          return
        }
        promptAdded ||= decoded !== null && !continuesTurn
        const into = historicalScope ?? translator.currentTurnScope()
        if (decoded) {
          append(identity, legacyItemBody(decoded, LEGACY_IMPORT_BLOCK_LIMITS), {
            turnScope: continuesTurn
              ? into.kind === 'turn'
                ? into
                : { kind: 'unknown' }
              : AGENT_JOURNAL_THREAD_SCOPE
          })
        }
        if (!continuesTurn && envelope && (imageOnlyPrompt || decoded?.role === 'user')) {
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
      const plans = await claudeTranscriptImportBatches({
        rows: [...mutations.values()],
        saved,
        dependencies,
        // Rows right after the running turn's prompt continue this chat; no divider precedes them.
        rewound: running?.prompted ? null : input.rewound,
        sessionId: input.sessionId,
        epoch: input.epoch,
        providerSessionId: input.providerSessionId,
        uuids,
        check: input.check
      })
      return compacted && plans?.[0] ? [{ ...plans[0], compacted }, ...plans.slice(1)] : plans
    },
    /** Where the running turn ended in the rows read, if it did. */
    runningTurnEnd: (): ClaudeTranscriptTurnEnd | null => tracker.end(),
    dispose: () => translator.dispose()
  }
}
