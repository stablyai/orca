// Groups compact root journal items into digest-backed turns bounded past prior-provider history.

import { setImmediate } from 'node:timers/promises'
import { compareAgentJournalItems } from '../../shared/agent-session/journal/agent-session-journal-position'
import {
  agyRecordedSlashCommandPrompt,
  digestAntigravityText,
  normalizeAntigravityText
} from './antigravity-transcript-prompt-digests'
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
      userItemId?: string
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

type CompactTurnItem = Extract<CompactRootJournalItem, { kind: 'turn' }>

type JournalTurnBuilder = {
  userItemId: string | null
  userText: string
  hasNonText: boolean
  importedOnly: boolean
  ignoredCompact: boolean
  assistantTexts: string[]
  startPosition: PositionedJournalItem
  endPosition: PositionedJournalItem
  turnItemIds: Set<string>
  sentMidTurn?: boolean
  answeredSteer?: boolean
  notAnswered?: boolean
}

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
  turn: PositionedJournalItem | undefined,
  turnForTurnItemId: Map<string, JournalTurnBuilder>
): void {
  target.turnItemIds.add(turnItemId)
  target.importedOnly = false
  turnForTurnItemId.set(turnItemId, target)
  if (turn) {
    target.startPosition = minJournalPosition(target.startPosition, turn)
    target.endPosition = maxJournalPosition(target.endPosition, turn)
  }
}

export async function buildAntigravityJournalTurns(input: {
  rootItems: readonly CompactRootJournalItem[]
  turnById: ReadonlyMap<string, CompactTurnItem>
  turnByUserItemId: ReadonlyMap<string, CompactTurnItem>
  commandTurnItemIds: ReadonlySet<string>
  rejectedSubmissionIds: ReadonlySet<string>
  queuedSubmissionIds: ReadonlySet<string>
  answeredSteerSubmissionIds?: ReadonlySet<string>
  notAnsweredSubmissionIds?: ReadonlySet<string>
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
      const start =
        item.kind === 'turn' && !item.commandTurn && item.ownership === 'own'
          ? (() => {
              const opener = item.userItemId ? itemsById.get(item.userItemId) : undefined
              return opener ? minJournalPosition(opener, item) : positionOfJournalItem(item)
            })()
          : item.kind === 'message' && item.ownLegacyStep
            ? positionOfJournalItem(item)
            : null
      if (start) {
        firstOwnAfterBoundary = firstOwnAfterBoundary
          ? minJournalPosition(firstOwnAfterBoundary, start)
          : start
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

  const builders: JournalTurnBuilder[] = []
  const turnForTurnItemId = new Map<string, JournalTurnBuilder>()
  const userScopedTurnIds = new Set<string>()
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
      }
      continue
    }
    if (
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
      const scopedCandidate = item.scopedTurnId ? input.turnById.get(item.scopedTurnId) : undefined
      // A prompt submitted while a self-opened wakeup turn is open must not claim that wakeup turn.
      const associated =
        input.turnByUserItemId.get(item.itemId) ??
        (scopedCandidate &&
        !turnForTurnItemId.has(scopedCandidate.itemId) &&
        scopedCandidate.userItemId !== scopedCandidate.itemId
          ? scopedCandidate
          : undefined)
      const ignoredCompact =
        item.ownLegacyStep &&
        associated === undefined &&
        normalizeAntigravityText(item.text) === '/compact'
      const entry: JournalTurnBuilder = {
        userItemId: item.itemId,
        userText: item.text,
        hasNonText: item.hasNonText,
        importedOnly: item.ownLegacyStep && associated === undefined,
        ignoredCompact,
        assistantTexts: [],
        startPosition: associated
          ? minJournalPosition(item, associated)
          : positionOfJournalItem(item),
        endPosition: associated
          ? maxJournalPosition(item, associated)
          : positionOfJournalItem(item),
        turnItemIds: new Set<string>(associated ? [associated.itemId] : []),
        sentMidTurn:
          scopedCandidate?.userItemId !== undefined &&
          scopedCandidate.userItemId !== scopedCandidate.itemId &&
          scopedCandidate.userItemId !== item.itemId,
        answeredSteer: input.answeredSteerSubmissionIds?.has(item.itemId) === true,
        notAnswered: input.notAnsweredSubmissionIds?.has(item.itemId) === true
      }
      builders.push(entry)
      if (associated) {
        turnForTurnItemId.set(associated.itemId, entry)
      }
    } else {
      let target = item.scopedTurnId ? turnForTurnItemId.get(item.scopedTurnId) : undefined
      const scopedTurn = item.scopedTurnId ? input.turnById.get(item.scopedTurnId) : undefined
      // Fold unprompted / background-wakeup replies into the preceding turn, keeping different user-opened turns isolated.
      if (!target && !item.scopedTurnId) {
        target = builders.at(-1)
      } else if (
        !target &&
        isFoldableSelfOpenedTurn(scopedTurn, conversationFloorPosition, userScopedTurnIds)
      ) {
        target = builders.findLast((builder) => !builder.ignoredCompact)
      }
      if (!target) {
        target = {
          userItemId: null,
          userText: '',
          hasNonText: false,
          importedOnly: item.ownLegacyStep && !item.scopedTurnId,
          ignoredCompact: false,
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
        attachTurnToBuilder(target, item.scopedTurnId, scopedTurn, turnForTurnItemId)
      } else if (!item.ownLegacyStep) {
        target.importedOnly = false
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
    // Drop adopted/imported `/compact` turns symmetrically with `readAntigravityTranscriptTurns`.
    journalTurns: builders
      .filter((entry) => !entry.ignoredCompact)
      .map((entry) => {
        const joinedAssist = normalizeAntigravityText(entry.assistantTexts.join('\n'))
        const normalizedUser = normalizeAntigravityText(entry.userText)
        const agyPrompt = agyRecordedSlashCommandPrompt(normalizedUser)
        const hasAssistText = joinedAssist.length > 0
        const importedOnly = entry.importedOnly && entry.turnItemIds.size === 0
        return {
          userItemId: entry.userItemId,
          userTextDigest: entry.userItemId !== null ? digestAntigravityText(normalizedUser) : null,
          userTextLength: normalizedUser.length,
          agyRecordedPrompt:
            agyPrompt === null
              ? null
              : { digest: digestAntigravityText(agyPrompt), length: agyPrompt.length },
          userTextEmpty: normalizedUser.length === 0,
          hasNonText: entry.hasNonText,
          importedOnly,
          hasAssistText,
          assistTextDigest: hasAssistText ? digestAntigravityText(joinedAssist) : null,
          startPosition: entry.startPosition,
          endPosition: entry.endPosition,
          turnItemIds: entry.turnItemIds,
          unansweredSteer:
            !hasAssistText &&
            (entry.notAnswered === true ||
              (entry.sentMidTurn === true && entry.answeredSteer !== true))
        }
      })
  }
}
