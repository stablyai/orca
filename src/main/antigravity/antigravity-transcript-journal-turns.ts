// Groups compact root journal items into digest-backed turns bounded past prior-provider history.

import { setImmediate } from 'node:timers/promises'
import type { AgentJournalCursor } from '../../shared/agent-session/journal/agent-session-journal-identity'
import type { parseAgentJournalItemKey } from '../../shared/agent-session/journal/agent-session-journal-item-key'
import { compareAgentJournalItems } from '../../shared/agent-session/journal/agent-session-journal-position'
import type { StructuredAgentSessionHistoryJournal } from '../native-chat/agent-session-wire/journal-ingress/structured-agent-session-journal-views'
import {
  digestAntigravityText,
  normalizeAntigravityText,
  stripRecognizedOrcaWrappers,
  type AntigravityJournalTurn,
  type PositionedJournalItem
} from './antigravity-transcript-turn-matching'

const ITEMS_PER_YIELD = 256

export type CompactRootJournalItem =
  | {
      kind: 'turn'
      itemId: string
      sequence: number
      sequenceIndex: number
      turnId: string
      userItemId?: string
      unsettled: boolean
      commandTurn: boolean
      ownership: 'own' | 'foreign' | 'minted'
    }
  | {
      kind: 'message'
      itemId: string
      sequence: number
      sequenceIndex: number
      role: 'user' | 'assistant'
      text: string
      hasNonText: boolean
      command: boolean
      scopedTurnId?: string
      ownLegacyStep: boolean
      foreignLegacyItem: boolean
      orcaClientMessageId?: string
    }

/** Reads a consistent journal snapshot via optimistic cursor bracketing without holding `readInOrder`. */
export async function captureOptimisticJournalSnapshot<View>(
  history: StructuredAgentSessionHistoryJournal,
  read: (physicalCursor: AgentJournalCursor) => Promise<View>,
  signal: AbortSignal
): Promise<View & { physicalCursor: AgentJournalCursor }> {
  signal.throwIfAborted()
  const physicalCursor = await history.reads.physicalCursor(signal)
  signal.throwIfAborted()
  const view = await read(physicalCursor)
  signal.throwIfAborted()
  const after = await history.reads.physicalCursor(signal)
  if (physicalCursor.epoch !== after.epoch || physicalCursor.sequence !== after.sequence) {
    throw new Error('stale-history')
  }
  return { ...view, physicalCursor }
}

export function classifyAntigravityTurnOwnership(
  turnId: string,
  parsedId: ReturnType<typeof parseAgentJournalItemKey>,
  namespacePrefix: string
): 'own' | 'foreign' | 'minted' {
  if (
    turnId.startsWith(namespacePrefix) ||
    (parsedId?.provider === 'legacy' &&
      parsedId.agent === 'antigravity' &&
      parsedId.recordId.startsWith(`turn-lifecycle:${namespacePrefix}`))
  ) {
    return 'own'
  }
  if (
    parsedId?.provider === 'legacy' &&
    parsedId.agent === 'antigravity' &&
    turnId.startsWith('m:')
  ) {
    return 'minted'
  }
  return 'foreign'
}

export function isForeignAntigravityMessage(
  parsedId: ReturnType<typeof parseAgentJournalItemKey>,
  sessionId: string,
  providerSessionId: string,
  namespacePrefix: string
): boolean {
  if (!parsedId || parsedId.provider === 'orca') {
    return false
  }
  if (parsedId.provider !== 'legacy' || parsedId.agent !== 'antigravity') {
    return true
  }
  const { recordId } = parsedId
  if (
    recordId.startsWith('item:p:') ||
    recordId.startsWith('frame:p:') ||
    recordId.startsWith('turn-lifecycle:p:')
  ) {
    const providerPart = recordId.slice(recordId.indexOf(':') + 1)
    return !providerPart.startsWith(namespacePrefix)
  }
  if (
    recordId.startsWith('item:m:') ||
    recordId.startsWith('frame:m:') ||
    recordId.startsWith('turn-lifecycle:m:')
  ) {
    return false
  }
  return parsedId.sessionId !== providerSessionId && parsedId.sessionId !== sessionId
}

export function positionOfJournalItem(item: PositionedJournalItem): PositionedJournalItem {
  return { sequence: item.sequence, sequenceIndex: item.sequenceIndex ?? 0 }
}

export function minJournalPosition(
  a: PositionedJournalItem,
  b: PositionedJournalItem
): PositionedJournalItem {
  return compareAgentJournalItems(a, b) <= 0 ? positionOfJournalItem(a) : positionOfJournalItem(b)
}

export function maxJournalPosition(
  a: PositionedJournalItem,
  b: PositionedJournalItem
): PositionedJournalItem {
  return compareAgentJournalItems(a, b) >= 0 ? positionOfJournalItem(a) : positionOfJournalItem(b)
}

export async function buildAntigravityJournalTurns(input: {
  rootItems: readonly CompactRootJournalItem[]
  turnById: ReadonlyMap<string, Extract<CompactRootJournalItem, { kind: 'turn' }>>
  turnByUserItemId: ReadonlyMap<string, Extract<CompactRootJournalItem, { kind: 'turn' }>>
  commandTurnItemIds: ReadonlySet<string>
  rejectedSubmissionIds: ReadonlySet<string>
  queuedSubmissionIds: ReadonlySet<string>
  hasForeignHistory: boolean
  priorBoundaryPosition: PositionedJournalItem | null
  signal: AbortSignal
}): Promise<{
  conversationFloorPosition: PositionedJournalItem | null
  journalTurns: AntigravityJournalTurn[]
}> {
  let conversationFloorPosition = input.priorBoundaryPosition
  if (input.hasForeignHistory) {
    let firstOwnAfterBoundary: PositionedJournalItem | null = null
    const itemsById = new Map(input.rootItems.map((item) => [item.itemId, item]))
    for (const item of input.rootItems) {
      if (
        input.priorBoundaryPosition &&
        compareAgentJournalItems(item, input.priorBoundaryPosition) <= 0
      ) {
        continue
      }
      if (item.kind === 'turn' && !item.commandTurn && item.ownership === 'own') {
        const opener = item.userItemId ? itemsById.get(item.userItemId) : undefined
        const start = opener ? minJournalPosition(opener, item) : positionOfJournalItem(item)
        firstOwnAfterBoundary = firstOwnAfterBoundary
          ? minJournalPosition(firstOwnAfterBoundary, start)
          : start
      } else if (item.kind === 'message' && item.ownLegacyStep) {
        const pos = positionOfJournalItem(item)
        firstOwnAfterBoundary = firstOwnAfterBoundary
          ? minJournalPosition(firstOwnAfterBoundary, pos)
          : pos
      }
    }
    if (!firstOwnAfterBoundary) {
      return { conversationFloorPosition, journalTurns: [] }
    }
    const candidateFloor = {
      sequence: firstOwnAfterBoundary.sequence,
      sequenceIndex: (firstOwnAfterBoundary.sequenceIndex ?? 0) - 1
    }
    conversationFloorPosition = input.priorBoundaryPosition
      ? maxJournalPosition(input.priorBoundaryPosition, candidateFloor)
      : candidateFloor
  }

  const builders: {
    userItemId: string | null
    userText: string
    hasNonText: boolean
    turnOutcomeUnsettled: boolean
    assistantTexts: string[]
    startPosition: PositionedJournalItem
    endPosition: PositionedJournalItem
    turnItemIds: Set<string>
  }[] = []
  const turnForTurnItemId = new Map<string, (typeof builders)[number]>()

  for (let index = 0; index < input.rootItems.length; index++) {
    const item = input.rootItems[index]!
    if (
      conversationFloorPosition &&
      compareAgentJournalItems(item, conversationFloorPosition) <= 0
    ) {
      continue
    }
    if (
      item.kind !== 'message' ||
      (item.scopedTurnId && input.commandTurnItemIds.has(item.scopedTurnId)) ||
      input.rejectedSubmissionIds.has(item.itemId) ||
      input.queuedSubmissionIds.has(item.itemId)
    ) {
      continue
    }
    if (item.role === 'user') {
      if (item.command) {
        continue
      }
      const associated =
        input.turnByUserItemId.get(item.itemId) ??
        (item.scopedTurnId ? input.turnById.get(item.scopedTurnId) : undefined)
      const entry = {
        userItemId: item.itemId,
        userText: item.text,
        hasNonText: item.hasNonText,
        turnOutcomeUnsettled: associated?.unsettled ?? false,
        assistantTexts: [],
        startPosition: associated
          ? minJournalPosition(item, associated)
          : positionOfJournalItem(item),
        endPosition: associated
          ? maxJournalPosition(item, associated)
          : positionOfJournalItem(item),
        turnItemIds: new Set<string>(associated ? [associated.itemId] : [])
      }
      builders.push(entry)
      if (associated) {
        turnForTurnItemId.set(associated.itemId, entry)
      }
    } else {
      let target = item.scopedTurnId ? turnForTurnItemId.get(item.scopedTurnId) : undefined
      // Never attach a turn-scoped assistant message from a different turn onto an earlier kept turn.
      if (!target && !item.scopedTurnId) {
        target = builders.at(-1)
      }
      if (!target) {
        const scopedTurn = item.scopedTurnId ? input.turnById.get(item.scopedTurnId) : undefined
        target = {
          userItemId: null,
          userText: '',
          hasNonText: false,
          turnOutcomeUnsettled: scopedTurn?.unsettled ?? false,
          assistantTexts: [],
          startPosition: scopedTurn
            ? minJournalPosition(scopedTurn, item)
            : positionOfJournalItem(item),
          endPosition: scopedTurn
            ? maxJournalPosition(scopedTurn, item)
            : positionOfJournalItem(item),
          turnItemIds: new Set<string>(item.scopedTurnId ? [item.scopedTurnId] : [])
        }
        builders.push(target)
        if (item.scopedTurnId) {
          turnForTurnItemId.set(item.scopedTurnId, target)
        }
      } else if (item.scopedTurnId) {
        target.turnItemIds.add(item.scopedTurnId)
      }
      if (item.text.length > 0) {
        target.assistantTexts.push(item.text)
      }
      target.startPosition = minJournalPosition(target.startPosition, item)
      target.endPosition = maxJournalPosition(target.endPosition, item)
    }
    if ((index + 1) % ITEMS_PER_YIELD === 0) {
      await setImmediate()
      input.signal.throwIfAborted()
    }
  }

  return {
    conversationFloorPosition,
    journalTurns: builders.map((entry) => {
      const joinedAssist = normalizeAntigravityText(entry.assistantTexts.join('\n'))
      const strippedUser = stripRecognizedOrcaWrappers(entry.userText)
      return {
        userItemId: entry.userItemId,
        userTextDigest: entry.userItemId !== null ? digestAntigravityText(strippedUser) : null,
        userTextEmpty: strippedUser.length === 0,
        hasNonText: entry.hasNonText,
        turnOutcomeUnsettled: entry.turnOutcomeUnsettled,
        hasAssistText: joinedAssist.length > 0,
        assistTextDigest: joinedAssist.length > 0 ? digestAntigravityText(joinedAssist) : null,
        startPosition: entry.startPosition,
        endPosition: entry.endPosition,
        turnItemIds: entry.turnItemIds
      }
    })
  }
}
