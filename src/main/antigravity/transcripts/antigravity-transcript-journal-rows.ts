// Reads the journal rows that matter for Antigravity reconciliation into compact items.

import { AGENT_SESSION_HARNESS_SWITCHED_PRESENTATION } from '#shared/agent-session/lifecycle/provider-switch/agent-session-provider-switch'
import { parseAgentJournalItemKey } from '#shared/agent-session/journal/agent-session-journal-item-key'
import { isRootAgentJournalItem } from '#shared/agent-session/journal/agent-session-journal-producer'
import type {
  AgentJournalItemBody,
  AgentJournalRenderItem
} from '#shared/agent-session/journal/agent-session-journal-types'
import { readAgentJournalTurn } from '#shared/agent-session/lifecycle/records/agent-session-turn-record'
import { isStructuredAgentSessionCommandTurnId } from '#shared/agent-session/view/structured-agent-session-command-turn-identity'
import { providerTimelineKeyPart } from '../../native-chat/agent-session-timeline/provider-timeline-identity'
import type { StructuredAgentSessionHistoryJournal } from '../../native-chat/agent-session-wire/journal-ingress/structured-agent-session-journal-views'
import { antigravityLegacyRecordKind } from './antigravity-imported-turn-record'
import {
  isFailedAntigravityTurn,
  recordAntigravitySignalItem
} from './antigravity-transcript-failed-turns'
import type { CompactRootJournalItem } from './antigravity-transcript-journal-turns'
import {
  digestAntigravityText,
  extractAntigravityMessageText
} from './antigravity-transcript-prompt-digests'
import {
  classifyAntigravityTurnOwnership,
  isForeignAntigravityMessage,
  maxJournalPosition,
  positionOfJournalItem,
  type PositionedJournalItem
} from './antigravity-transcript-turn-matching'

export const MAX_RECONCILE_JOURNAL_ROWS = 16_384
const MAX_RECONCILE_TEXT_BYTES = 16 * 1024 * 1024

type ConversationIds = { sessionId: string; providerSessionId: string }

type AntigravityJournalRows = {
  rootItems: CompactRootJournalItem[]
  turnsWithProviderOutput: Set<string>
  keptStepRevisions: Map<string, { revision: number; bodyDigest: string }>
  /** The last switch from another agent; null when there was none. */
  priorBoundaryPosition: PositionedJournalItem | null
  retainedTextBytes: number
}

export function laterBoundary(
  boundary: PositionedJournalItem | null,
  item: PositionedJournalItem
): PositionedJournalItem {
  const position = positionOfJournalItem(item)
  return boundary ? maxJournalPosition(boundary, position) : position
}

/** Keeps one row of the conversation itself; false when the kept text passes the limit. */
function keepRootRow(
  rows: AntigravityJournalRows,
  ids: ConversationIds,
  namespacePrefix: string,
  body: AgentJournalItemBody,
  item: AgentJournalRenderItem
): boolean {
  const parsedId = parseAgentJournalItemKey(item.itemId)
  const legacyKind = antigravityLegacyRecordKind(parsedId, ids.providerSessionId)
  const ownLegacyStep = legacyKind === 'step'
  const ownLegacyTurn = legacyKind === 'turn'
  if ((ownLegacyStep && body.kind === 'message') || (ownLegacyTurn && body.kind === 'turn')) {
    rows.keptStepRevisions.set(item.itemId, {
      revision: item.revision,
      bodyDigest: digestAntigravityText(JSON.stringify(body))
    })
  }
  const turn = readAgentJournalTurn(body)
  if (turn) {
    rows.rootItems.push({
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
    return true
  }
  if (recordAntigravitySignalItem(body, item, rows.rootItems, rows.turnsWithProviderOutput)) {
    return true
  }
  if (body.kind !== 'message' || (body.role !== 'user' && body.role !== 'assistant')) {
    return true
  }
  const { text, hasNonText } = extractAntigravityMessageText(body)
  rows.retainedTextBytes += Buffer.byteLength(text, 'utf8')
  if (rows.retainedTextBytes > MAX_RECONCILE_TEXT_BYTES) {
    return false
  }
  rows.rootItems.push({
    kind: 'message',
    itemId: item.itemId,
    sequence: item.sequence,
    sequenceIndex: item.sequenceIndex ?? 0,
    role: body.role,
    text,
    hasNonText,
    command: body.role === 'user' && body.command !== undefined,
    ...(item.turnScope?.kind === 'turn' ? { scopedTurnId: item.turnScope.turnItemId } : {}),
    ownLegacyStep,
    foreignLegacyItem: isForeignAntigravityMessage(
      parsedId,
      ids.sessionId,
      ids.providerSessionId,
      namespacePrefix
    ),
    ...(parsedId?.provider === 'orca' ? { orcaClientMessageId: parsedId.clientMessageId } : {})
  })
  return true
}

/** Reads the rows after the context floor; null when there are too many or too much text. */
export async function readAntigravityJournalRows(
  input: ConversationIds & {
    history: StructuredAgentSessionHistoryJournal
    signal: AbortSignal
  },
  contextFloorSequence: number
): Promise<AntigravityJournalRows | null> {
  const namespacePrefix = `p:${providerTimelineKeyPart(input.providerSessionId)}:`
  const rows: AntigravityJournalRows = {
    rootItems: [],
    turnsWithProviderOutput: new Set(),
    keptStepRevisions: new Map(),
    priorBoundaryPosition: null,
    retainedTextBytes: 0
  }
  let visitedRows = 0
  const tooLarge = new AbortController()
  const visitSignal = AbortSignal.any([input.signal, tooLarge.signal])
  try {
    await input.history.reads.visitItems(
      // Whole items: transcript matching compares full message text and body digests.
      { kinds: ['message', 'turn', 'status'], signal: visitSignal },
      (_key, sequence, body, linkage, item) => {
        if (++visitedRows > MAX_RECONCILE_JOURNAL_ROWS) {
          tooLarge.abort()
          return
        }
        if (sequence <= contextFloorSequence) {
          return
        }
        if (
          body.kind === 'status' &&
          body.presentation === AGENT_SESSION_HARNESS_SWITCHED_PRESENTATION
        ) {
          rows.priorBoundaryPosition = laterBoundary(rows.priorBoundaryPosition, item)
          return
        }
        if (
          isRootAgentJournalItem(linkage) &&
          !keepRootRow(rows, input, namespacePrefix, body, item)
        ) {
          tooLarge.abort()
        }
      }
    )
  } catch (error) {
    if (!tooLarge.signal.aborted || input.signal.aborted) {
      throw error
    }
  }
  return tooLarge.signal.aborted ? null : rows
}
