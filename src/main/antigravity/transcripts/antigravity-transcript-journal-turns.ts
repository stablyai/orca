// Groups compact root journal items into digest-backed turns bounded past prior-provider history.

import { setImmediate } from 'node:timers/promises'
import { compareAgentJournalItems } from '#shared/agent-session/journal/agent-session-journal-position'
import {
  finalizeAntigravityJournalTurn,
  type JournalTurnBuilder
} from './antigravity-transcript-failed-turns'
import { normalizeAntigravityText } from './antigravity-transcript-prompt-digests'
import {
  maxJournalPosition,
  minJournalPosition,
  positionOfJournalItem,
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
      failed: boolean
      userItemId?: string
      commandTurn: boolean
      importedTurn?: true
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
  | {
      kind: 'signal'
      signal: 'provider-output' | 'error-status'
      itemId: string
      sequence: number
      sequenceIndex: number
    }

type CompactTurnItem = Extract<CompactRootJournalItem, { kind: 'turn' }>

function isFoldableSelfOpenedTurn(
  turn: CompactTurnItem | undefined,
  floor: PositionedJournalItem | null,
  userScopedTurnIds: ReadonlySet<string>
): turn is CompactTurnItem {
  return (
    turn !== undefined &&
    !turn.commandTurn &&
    turn.ownership !== 'foreign' &&
    (!floor || compareAgentJournalItems(turn, floor) > 0) &&
    (turn.userItemId === turn.itemId ||
      (turn.userItemId === undefined && !userScopedTurnIds.has(turn.itemId)))
  )
}

function attachTurnToBuilder(
  target: JournalTurnBuilder,
  turnItemId: string,
  turn: CompactTurnItem | undefined,
  turnForTurnItemId: Map<string, JournalTurnBuilder>
): void {
  target.turnItemIds.add(turnItemId)
  target.importedOnly &&= turn?.importedTurn === true
  turnForTurnItemId.set(turnItemId, target)
  if (turn) {
    target.startPosition = minJournalPosition(target.startPosition, turn)
    target.endPosition = maxJournalPosition(target.endPosition, turn)
  }
}

type AntigravityJournalTurnsInput = {
  rootItems: readonly CompactRootJournalItem[]
  turnById: ReadonlyMap<string, CompactTurnItem>
  turnByUserItemId: ReadonlyMap<string, CompactTurnItem>
  commandTurnItemIds: ReadonlySet<string>
  rejectedSubmissionIds: ReadonlySet<string>
  queuedSubmissionIds: ReadonlySet<string>
  answeredSteerSubmissionIds?: ReadonlySet<string>
  notAnsweredSubmissionIds?: ReadonlySet<string>
  turnsWithProviderOutput?: ReadonlySet<string>
  hasForeignHistory: boolean
  priorBoundaryPosition: PositionedJournalItem | null
  signal: AbortSignal
}

type CompactMessageItem = Extract<CompactRootJournalItem, { kind: 'message' }>

type TurnGrouping = {
  input: AntigravityJournalTurnsInput
  floor: PositionedJournalItem | null
  builders: JournalTurnBuilder[]
  turnForTurnItemId: Map<string, JournalTurnBuilder>
  userScopedTurnIds: Set<string>
}

/** Where a turn or reply of this conversation starts; null for anything another provider may own. */
function startOfOwnItem(
  item: CompactRootJournalItem,
  itemsById: ReadonlyMap<string, CompactRootJournalItem>
): PositionedJournalItem | null {
  if (item.kind === 'turn' && !item.commandTurn && item.ownership === 'own') {
    const opener = item.userItemId ? itemsById.get(item.userItemId) : undefined
    return opener ? minJournalPosition(opener, item) : positionOfJournalItem(item)
  }
  return item.kind === 'message' && item.ownLegacyStep ? positionOfJournalItem(item) : null
}

/** The position just before this conversation's first own item; null when it has none. */
function floorBelowOwnItems(
  rootItems: readonly CompactRootJournalItem[],
  priorBoundary: PositionedJournalItem | null
): PositionedJournalItem | null {
  let firstOwn: PositionedJournalItem | null = null
  const itemsById = new Map(rootItems.map((item) => [item.itemId, item]))
  for (const item of rootItems) {
    if (priorBoundary && compareAgentJournalItems(item, priorBoundary) <= 0) {
      continue
    }
    const start = startOfOwnItem(item, itemsById)
    if (start) {
      firstOwn = firstOwn ? minJournalPosition(firstOwn, start) : start
    }
  }
  if (!firstOwn) {
    return null
  }
  const floor = { sequence: firstOwn.sequence, sequenceIndex: (firstOwn.sequenceIndex ?? 0) - 1 }
  return priorBoundary ? maxJournalPosition(priorBoundary, floor) : floor
}

function openTurnForPrompt(item: CompactMessageItem, grouping: TurnGrouping): void {
  const { input, builders, turnForTurnItemId } = grouping
  const scopedCandidate = item.scopedTurnId ? input.turnById.get(item.scopedTurnId) : undefined
  // A prompt submitted while a self-opened wakeup turn is open must not claim that wakeup turn.
  const associated =
    input.turnByUserItemId.get(item.itemId) ??
    (scopedCandidate &&
    !turnForTurnItemId.has(scopedCandidate.itemId) &&
    scopedCandidate.userItemId !== scopedCandidate.itemId
      ? scopedCandidate
      : undefined)
  const nativeTurn = associated !== undefined && !associated.importedTurn
  const ignoredCompact =
    item.ownLegacyStep && !nativeTurn && normalizeAntigravityText(item.text) === '/compact'
  const entry: JournalTurnBuilder = {
    userItemId: item.itemId,
    userText: item.text,
    hasNonText: item.hasNonText,
    importedOnly: item.ownLegacyStep && !nativeTurn,
    ignoredCompact,
    assistantTexts: [],
    startPosition: associated ? minJournalPosition(item, associated) : positionOfJournalItem(item),
    endPosition: associated ? maxJournalPosition(item, associated) : positionOfJournalItem(item),
    turnItemIds: new Set<string>(associated ? [associated.itemId] : []),
    sentMidTurn:
      scopedCandidate?.userItemId !== undefined &&
      scopedCandidate.userItemId !== scopedCandidate.itemId &&
      scopedCandidate.userItemId !== item.itemId,
    answeredSteer: input.answeredSteerSubmissionIds?.has(item.itemId) === true,
    notAnswered: input.notAnsweredSubmissionIds?.has(item.itemId) === true,
    hasProviderOutput:
      associated !== undefined && input.turnsWithProviderOutput?.has(associated.itemId) === true,
    hasFailedTurn: associated ? associated.failed === true : undefined,
    hasErrorStatus: false
  }
  builders.push(entry)
  if (associated) {
    turnForTurnItemId.set(associated.itemId, entry)
  }
}

function addReply(item: CompactMessageItem, grouping: TurnGrouping): void {
  const { input, floor, builders, turnForTurnItemId, userScopedTurnIds } = grouping
  let target = item.scopedTurnId ? turnForTurnItemId.get(item.scopedTurnId) : undefined
  const scopedTurn = item.scopedTurnId ? input.turnById.get(item.scopedTurnId) : undefined
  // Fold unprompted / background-wakeup replies into the preceding turn, keeping different user-opened turns isolated.
  if (!target && !item.scopedTurnId) {
    target = builders.at(-1)
  } else if (!target && isFoldableSelfOpenedTurn(scopedTurn, floor, userScopedTurnIds)) {
    target = builders.findLast((builder) => !builder.ignoredCompact)
  }
  if (!target) {
    target = {
      userItemId: null,
      userText: '',
      hasNonText: false,
      importedOnly: true,
      ignoredCompact: false,
      assistantTexts: [],
      startPosition: positionOfJournalItem(item),
      endPosition: positionOfJournalItem(item),
      turnItemIds: new Set<string>(),
      hasProviderOutput: true,
      hasFailedTurn: false,
      hasErrorStatus: false
    }
    builders.push(target)
  }
  if (item.scopedTurnId) {
    attachTurnToBuilder(target, item.scopedTurnId, scopedTurn, turnForTurnItemId)
  }
  target.importedOnly &&= item.ownLegacyStep
  target.hasProviderOutput = true
  if (item.text.length > 0) {
    target.assistantTexts.push(item.text)
  }
  target.startPosition = minJournalPosition(target.startPosition, item)
  target.endPosition = maxJournalPosition(target.endPosition, item)
}

export async function buildAntigravityJournalTurns(input: AntigravityJournalTurnsInput): Promise<{
  conversationFloorPosition: PositionedJournalItem | null
  journalTurns: AntigravityJournalTurn[]
}> {
  let conversationFloorPosition = input.priorBoundaryPosition
  if (input.hasForeignHistory) {
    const floor = floorBelowOwnItems(input.rootItems, input.priorBoundaryPosition)
    if (!floor) {
      return { conversationFloorPosition, journalTurns: [] }
    }
    conversationFloorPosition = floor
  }

  const builders: JournalTurnBuilder[] = []
  const turnForTurnItemId = new Map<string, JournalTurnBuilder>()
  const userScopedTurnIds = new Set<string>()
  let lastUserWasExcluded = false
  for (const item of input.rootItems) {
    if (
      item.kind === 'message' &&
      item.role === 'user' &&
      !item.command &&
      item.scopedTurnId &&
      !input.commandTurnItemIds.has(item.scopedTurnId) &&
      !input.rejectedSubmissionIds.has(item.itemId) &&
      !input.queuedSubmissionIds.has(item.itemId)
    ) {
      userScopedTurnIds.add(item.scopedTurnId)
    }
  }
  const grouping: TurnGrouping = {
    input,
    floor: conversationFloorPosition,
    builders,
    turnForTurnItemId,
    userScopedTurnIds
  }

  for (let index = 0; index < input.rootItems.length; index++) {
    const item = input.rootItems[index]!
    if (
      conversationFloorPosition &&
      compareAgentJournalItems(item, conversationFloorPosition) <= 0
    ) {
      continue
    }
    if (item.kind === 'turn') {
      // Fold unprompted / background-wakeup turns into the preceding kept turn to match agy's transcript.
      const preceding = builders.findLast((builder) => !builder.ignoredCompact)
      if (
        isFoldableSelfOpenedTurn(item, conversationFloorPosition, userScopedTurnIds) &&
        !turnForTurnItemId.has(item.itemId) &&
        preceding
      ) {
        attachTurnToBuilder(preceding, item.itemId, item, turnForTurnItemId)
        preceding.hasProviderOutput = true
      }
      continue
    }
    if (item.kind === 'signal') {
      const target = !lastUserWasExcluded ? builders.at(-1) : undefined
      if (target && !target.ignoredCompact) {
        if (item.signal === 'provider-output') {
          target.hasProviderOutput = true
        } else if (target.answeredSteer !== true) {
          target.hasErrorStatus = true
        }
      }
      continue
    }
    if (
      (item.scopedTurnId && input.commandTurnItemIds.has(item.scopedTurnId)) ||
      input.rejectedSubmissionIds.has(item.itemId) ||
      input.queuedSubmissionIds.has(item.itemId)
    ) {
      if (item.role === 'user') {
        lastUserWasExcluded = true
      }
      continue
    }
    if (item.role === 'user') {
      if (item.command) {
        lastUserWasExcluded = true
        continue
      }
      lastUserWasExcluded = false
      openTurnForPrompt(item, grouping)
    } else {
      addReply(item, grouping)
    }
    if ((index + 1) % ITEMS_PER_YIELD === 0) {
      await setImmediate()
      input.signal.throwIfAborted()
    }
  }

  return {
    conversationFloorPosition,
    // Drop adopted/imported `/compact` turns symmetrically with `readAntigravityTranscriptTurns`.
    journalTurns: builders
      .filter((entry) => !entry.ignoredCompact)
      .map(finalizeAntigravityJournalTurn)
  }
}
