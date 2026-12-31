// Captures a bounded journal snapshot and resolves submission states for Antigravity reconciliation.

import { setImmediate } from 'node:timers/promises'
import { AGENT_SESSION_HARNESS_SWITCHED_PRESENTATION } from '#shared/agent-session/lifecycle/provider-switch/agent-session-provider-switch'
import {
  agentJournalSubmissionKey,
  parseAgentJournalItemKey
} from '#shared/agent-session/journal/agent-session-journal-item-key'
import { compareAgentJournalItems } from '#shared/agent-session/journal/agent-session-journal-position'
import { isRootAgentJournalItem } from '#shared/agent-session/journal/agent-session-journal-producer'
import { isAgentSessionReplyBoundaryFrame } from '#shared/agent-session/journal/agent-session-reply-boundary'
import { readAgentJournalTurn } from '#shared/agent-session/lifecycle/records/agent-session-turn-record'
import { isQueuedAgentJournalSubmission } from '#shared/agent-session/requests/agent-session-queued-submission'
import { providerTimelineKeyPart } from '../../native-chat/agent-session-timeline/provider-timeline-identity'
import type { StructuredAgentSessionHistoryJournal } from '../../native-chat/agent-session-wire/journal-ingress/structured-agent-session-journal-views'
import { isStructuredAgentSessionCommandTurnId } from '#shared/agent-session/view/structured-agent-session-command-turn-identity'
import { antigravityLegacyRecordKind } from './antigravity-imported-turn-record'
import {
  clearUnrecordedFailureWithExecutionOutputs,
  emptyAntigravityJournalView as emptyView,
  isFailedAntigravityTurn,
  recordAntigravitySignalItem
} from './antigravity-transcript-failed-turns'
import {
  buildAntigravityJournalTurns,
  type CompactRootJournalItem
} from './antigravity-transcript-journal-turns'
import {
  digestAntigravityText,
  extractAntigravityMessageText
} from './antigravity-transcript-prompt-digests'
import {
  captureOptimisticJournalSnapshot,
  classifyAntigravityTurnOwnership,
  isForeignAntigravityMessage,
  maxJournalPosition,
  positionOfJournalItem,
  type AntigravityJournalTurn,
  type PositionedJournalItem
} from './antigravity-transcript-turn-matching'

export const MAX_RECONCILE_JOURNAL_ROWS = 16_384
const MAX_RECONCILE_TEXT_BYTES = 16 * 1024 * 1024
const ITEMS_PER_YIELD = 256

export type AntigravityJournalView = {
  physicalCursor: { epoch: string; sequence: number }
  hasActiveWork: boolean
  tooLarge: boolean
  hasRows: boolean
  contextFloorSequence: number
  hasPriorConversation: boolean
  conversationFloorPosition: PositionedJournalItem | null
  queuedSubmissionIds: ReadonlySet<string>
  journalTurns: readonly AntigravityJournalTurn[]
  keptStepRevisions: ReadonlyMap<string, { revision: number; bodyDigest: string }>
  replyBoundaries?: ReadonlyMap<string, { itemId: string; revision: number }>
}

export async function readAntigravityJournalView(input: {
  sessionId: string
  providerSessionId: string
  hasPriorConversation: boolean
  history: StructuredAgentSessionHistoryJournal
  signal: AbortSignal
}): Promise<AntigravityJournalView> {
  return captureOptimisticJournalSnapshot(
    input.history,
    async () => {
      const [inputBatch, runningTurn, contextFloor, hasRows] = await Promise.all([
        input.history.reads.input({
          kind: 'batch',
          reads: [{ kind: 'unsettled-submissions' }, { kind: 'first-queued' }]
        }),
        input.history.reads.runningTurn({ root: true, signal: input.signal }),
        input.history.reads.contextFloor(),
        input.history.reads.hasItems(input.signal)
      ])
      input.signal.throwIfAborted()
      const contextFloorSequence = contextFloor?.sequence ?? 0
      const [unsettledResult, firstQueuedResult] = inputBatch.results
      const unsettled =
        unsettledResult?.kind === 'unsettled-submissions' ? unsettledResult.submissions : []
      if (unsettled.length > 0 || runningTurn !== null) {
        return emptyView(true, false, hasRows, contextFloorSequence, input.hasPriorConversation)
      }
      const queuedSubmissionIds = new Set<string>()
      if (firstQueuedResult?.kind === 'first-queued' && firstQueuedResult.submission) {
        queuedSubmissionIds.add(
          agentJournalSubmissionKey(firstQueuedResult.submission.clientMessageId)
        )
      }

      const namespacePrefix = `p:${providerTimelineKeyPart(input.providerSessionId)}:`
      const rootItems: CompactRootJournalItem[] = []
      const turnsWithProviderOutput = new Set<string>()
      const keptStepRevisions = new Map<string, { revision: number; bodyDigest: string }>()
      const replyBoundaries = new Map<string, { itemId: string; revision: number }>()
      let lastReply: { itemId: string; turnItemId: string } | undefined
      let priorBoundaryPosition: PositionedJournalItem | null = null
      let visitedRows = 0
      let retainedTextBytes = 0
      let tooLarge = false

      const stop = new AbortController()
      const visitSignal = AbortSignal.any([input.signal, stop.signal])
      try {
        await input.history.reads.visitItems(
          // Whole items: transcript matching compares full message text and body digests.
          { kinds: ['message', 'turn', 'status'], signal: visitSignal },
          (_key, sequence, body, linkage, item) => {
            if (++visitedRows > MAX_RECONCILE_JOURNAL_ROWS) {
              tooLarge = true
              stop.abort()
              return
            }
            if (sequence <= contextFloorSequence) {
              return
            }
            const previous = lastReply
            lastReply = undefined
            if (
              body.kind === 'status' &&
              body.presentation === AGENT_SESSION_HARNESS_SWITCHED_PRESENTATION
            ) {
              const pos = positionOfJournalItem(item)
              priorBoundaryPosition = priorBoundaryPosition
                ? maxJournalPosition(priorBoundaryPosition, pos)
                : pos
              return
            }
            if (!isRootAgentJournalItem(linkage)) {
              return
            }
            const parsedId = parseAgentJournalItemKey(item.itemId)
            if (item.turnScope?.kind === 'turn') {
              if (body.kind === 'message' && body.role === 'assistant') {
                lastReply = { itemId: item.itemId, turnItemId: item.turnScope.turnItemId }
              } else if (
                previous?.turnItemId === item.turnScope.turnItemId &&
                body.kind === 'status' &&
                isAgentSessionReplyBoundaryFrame(body.providerFrame) &&
                parsedId?.provider === 'legacy' &&
                parsedId.agent === 'antigravity' &&
                parsedId.sessionId === input.sessionId &&
                parsedId.recordId.startsWith(`item:${namespacePrefix}`)
              ) {
                replyBoundaries.set(previous.itemId, {
                  itemId: item.itemId,
                  revision: item.revision
                })
              }
            }
            const legacyKind = antigravityLegacyRecordKind(parsedId, input.providerSessionId)
            const ownLegacyStep = legacyKind === 'step'
            const ownLegacyTurn = legacyKind === 'turn'
            if (
              (ownLegacyStep && body.kind === 'message') ||
              (ownLegacyTurn && body.kind === 'turn')
            ) {
              keptStepRevisions.set(item.itemId, {
                revision: item.revision,
                bodyDigest: digestAntigravityText(JSON.stringify(body))
              })
            }
            const turn = readAgentJournalTurn(body)
            if (turn) {
              rootItems.push({
                kind: 'turn',
                itemId: item.itemId,
                sequence: item.sequence,
                sequenceIndex: item.sequenceIndex ?? 0,
                turnId: turn.turnId,
                failed: isFailedAntigravityTurn(turn),
                ...(turn.userItemId ? { userItemId: turn.userItemId } : {}),
                commandTurn: isStructuredAgentSessionCommandTurnId(turn.turnId),
                ...(ownLegacyTurn ? { importedTurn: true as const } : {}),
                ownership: classifyAntigravityTurnOwnership(turn.turnId, parsedId, namespacePrefix)
              })
              return
            }
            if (recordAntigravitySignalItem(body, item, rootItems, turnsWithProviderOutput)) {
              return
            }
            if (body.kind !== 'message' || (body.role !== 'user' && body.role !== 'assistant')) {
              return
            }
            const { text, hasNonText } = extractAntigravityMessageText(body)
            retainedTextBytes += Buffer.byteLength(text, 'utf8')
            if (retainedTextBytes > MAX_RECONCILE_TEXT_BYTES) {
              tooLarge = true
              stop.abort()
              return
            }
            rootItems.push({
              kind: 'message',
              itemId: item.itemId,
              sequence: item.sequence,
              sequenceIndex: item.sequenceIndex ?? 0,
              role: body.role,
              text,
              hasNonText,
              command: body.role === 'user' && body.command !== undefined,
              ...(item.turnScope?.kind === 'turn'
                ? { scopedTurnId: item.turnScope.turnItemId }
                : {}),
              ownLegacyStep,
              foreignLegacyItem: isForeignAntigravityMessage(
                parsedId,
                input.sessionId,
                input.providerSessionId,
                namespacePrefix
              ),
              ...(parsedId?.provider === 'orca'
                ? { orcaClientMessageId: parsedId.clientMessageId }
                : {})
            })
          }
        )
      } catch (error) {
        if (!stop.signal.aborted || input.signal.aborted) {
          throw error
        }
      }
      if (tooLarge) {
        return emptyView(false, true, hasRows, contextFloorSequence, input.hasPriorConversation)
      }

      rootItems.sort(compareAgentJournalItems)
      const turnById = new Map<string, Extract<CompactRootJournalItem, { kind: 'turn' }>>()
      const turnByUserItemId = new Map<string, Extract<CompactRootJournalItem, { kind: 'turn' }>>()
      const commandTurnItemIds = new Set<string>()
      const rejectedSubmissionIds = new Set<string>()
      const answeredSteerSubmissionIds = new Set<string>()
      const notAnsweredSubmissionIds = new Set<string>()
      let hasForeignHistory = input.hasPriorConversation || priorBoundaryPosition !== null

      for (let index = 0; index < rootItems.length; index++) {
        const item = rootItems[index]!
        if (item.kind === 'turn') {
          if (item.commandTurn) {
            commandTurnItemIds.add(item.itemId)
          } else {
            turnById.set(item.itemId, item)
            if (item.userItemId) {
              turnByUserItemId.set(item.userItemId, item)
            }
            if (item.ownership === 'foreign') {
              hasForeignHistory = true
              const pos = positionOfJournalItem(item)
              priorBoundaryPosition = priorBoundaryPosition
                ? maxJournalPosition(priorBoundaryPosition, pos)
                : pos
            }
          }
        } else if (item.kind === 'message' && item.foreignLegacyItem) {
          hasForeignHistory = true
          const pos = positionOfJournalItem(item)
          priorBoundaryPosition = priorBoundaryPosition
            ? maxJournalPosition(priorBoundaryPosition, pos)
            : pos
        }
        if ((index + 1) % ITEMS_PER_YIELD === 0) {
          await setImmediate()
          input.signal.throwIfAborted()
        }
      }

      // Check bounded visited orca submissions directly so admitted-then-rejected sends are excluded.
      let submissionChecks = 0
      for (const item of rootItems) {
        if (item.kind !== 'message' || !item.orcaClientMessageId) {
          continue
        }
        const submission = await input.history.reads.submission(item.orcaClientMessageId)
        input.signal.throwIfAborted()
        if (submission) {
          if (submission.dispatchState === 'rejected') {
            rejectedSubmissionIds.add(item.itemId)
          } else if (isQueuedAgentJournalSubmission(submission)) {
            queuedSubmissionIds.add(item.itemId)
          } else if (
            submission.dispatchState === 'pending' ||
            submission.dispatchState === 'unknown'
          ) {
            return emptyView(true, false, hasRows, contextFloorSequence, hasForeignHistory)
          } else if (submission.dispatchState === 'accepted') {
            if (submission.answeredInTurn != null) {
              answeredSteerSubmissionIds.add(item.itemId)
            }
            if (submission.notAnswered === 'stop' || submission.notAnswered === 'close') {
              notAnsweredSubmissionIds.add(item.itemId)
            }
          }
        }
        if (++submissionChecks % ITEMS_PER_YIELD === 0) {
          await setImmediate()
          input.signal.throwIfAborted()
        }
      }

      const { conversationFloorPosition, journalTurns } = await buildAntigravityJournalTurns({
        rootItems,
        turnById,
        turnByUserItemId,
        commandTurnItemIds,
        rejectedSubmissionIds,
        queuedSubmissionIds,
        answeredSteerSubmissionIds,
        notAnsweredSubmissionIds,
        turnsWithProviderOutput,
        hasForeignHistory,
        priorBoundaryPosition,
        signal: input.signal
      })
      await clearUnrecordedFailureWithExecutionOutputs(
        input.history,
        journalTurns,
        contextFloorSequence,
        input.signal
      )
      return {
        hasActiveWork: false,
        tooLarge: false,
        hasRows,
        contextFloorSequence,
        hasPriorConversation: hasForeignHistory,
        conversationFloorPosition,
        queuedSubmissionIds,
        journalTurns,
        keptStepRevisions,
        replyBoundaries
      }
    },
    input.signal
  )
}
