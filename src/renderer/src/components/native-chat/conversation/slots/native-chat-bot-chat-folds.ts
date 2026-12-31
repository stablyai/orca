// A bot's chat folds back-to-back background updates into one row (`updates`, oldest first, the first
// row included). The fold keeps its first row's slot, so a lone update turns into the fold in place
// when a second arrives, and its open state is keyed by the oldest row it holds (`nativeChatBotFoldKey`),
// which survives a merge that replaces its first row. Anything that isn't an update (the owner's words,
// the bot's turns and bars, receipts, diffs, Needs you cards, failures) ends the fold.
import type { NativeChatMessage } from '#shared/native-chat/native-chat-types'
import { agentMessageSessionWorker } from '#shared/agent-session/view/messages/agent-message-dispatch'
import type { OrchestrationSessionWorker } from '#shared/orchestration-session-workers'
import { mailNoticeMessageIds } from '#shared/bots/requests/bot-request-card-view'
import {
  anchorNativeChatTimedRows,
  type TimedRowMessages
} from '#shared/native-chat/transcript/native-chat-timed-row-anchors'
import {
  nativeChatBotChatRowKind,
  nativeChatBotNoteAskedItems,
  type NativeChatBotAskedItem
} from '#shared/native-chat/transcript/bot-chat/native-chat-bot-chat-rows'
import { nativeChatBotCardOf } from '#shared/native-chat/bot-cards/native-chat-bot-card-kind'
import { nativeChatNoticeBlock } from '#shared/native-chat/transcript/notices/native-chat-notice'
import { NATIVE_CHAT_ONE_LINE_ROW_PX } from '../../viewport/virtualization/native-chat-row-height-estimate'
import { nativeChatBotFoldDisclosureKey } from '../../messages/disclosure/native-chat-disclosure-keys'
import { nativeChatMessageSlotHeight } from './native-chat-message-slot-height'
import { timedSlotMessages } from './native-chat-timed-slot-messages'
import type { NativeChatTranscriptSlotsInput } from './native-chat-transcript-input'
import type {
  NativeChatMessageSlot,
  NativeChatTranscriptSlot
} from './native-chat-transcript-slots'

/** What a bot's chat adds to a message slot. */
export type BotChatSlotFields = {
  /** Back-to-back background updates folded into one row, oldest first, with the slot's message as
   *  the first. Two or more; a lone update has none. */
  updates?: readonly NativeChatMessage[]
  /** The items this note asked the owner about, drawn as Needs you cards. */
  needsYou?: readonly NativeChatBotAskedItem[]
  /** The owner needs Copy URL, so the saved automation draws as a card. */
  webhookSetupCard?: boolean
  botUpdateKey?: string
  /** A fold taking the place of its lone first row, which fades out over it. */
  replacesRow?: boolean
}

function failedWorker(
  message: NativeChatMessage,
  workers: readonly OrchestrationSessionWorker[]
): boolean {
  return (
    message.from !== undefined && agentMessageSessionWorker(message, workers)?.state === 'failed'
  )
}

/** Kept out of folds: a request to a bot must mount to read its answer. */
function isRequestToBot(message: NativeChatMessage): boolean {
  const notice = nativeChatNoticeBlock(message.blocks)
  const card = notice && nativeChatBotCardOf(notice)
  return card?.kind === 'botRequest' && !card.value.client
}

/** A drawn background update with nothing of its own around it (a bar, a diff, a receipt). */
function nativeChatSlotIsBotUpdate(
  slot: NativeChatTranscriptSlot,
  workers: readonly OrchestrationSessionWorker[],
  resolvedAskMessageIds?: ReadonlySet<string>
): slot is NativeChatMessageSlot {
  if (
    slot.kind !== 'message' ||
    !slot.drawsMessage ||
    slot.folded ||
    slot.leaving !== undefined ||
    slot.receipt !== undefined ||
    slot.status !== undefined ||
    slot.turnDiff !== undefined ||
    slot.openedPullRequests !== undefined ||
    slot.workRun !== undefined ||
    slot.itemNotes !== undefined ||
    slot.webhookSetupCard ||
    slot.needsYou !== undefined
  ) {
    return false
  }
  const { message } = slot
  const kind = nativeChatBotChatRowKind(message)
  return (
    (kind === 'update' || (kind === 'ask' && resolvedAskMessageIds?.has(message.id) === true)) &&
    !failedWorker(message, workers) &&
    !isRequestToBot(message)
  )
}

/** The oldest row a member stands for: itself, or the earliest row the Dispatch merge folded into it. */
function oldestId(message: NativeChatMessage): string {
  return message.mergedEvents?.at(-1)?.id ?? message.id
}

export function botUpdateMemberIds(message: NativeChatMessage): string[] {
  return [message.id, ...(message.mergedEvents?.map((event) => event.id) ?? [])]
}

/** What a fold's open state is kept by: its oldest row, which no later arrival or merge replaces. */
export function nativeChatBotFoldKey(updates: readonly NativeChatMessage[]): string {
  return nativeChatBotFoldDisclosureKey(oldestId(updates[0]!))
}

/** How many rows a fold stands for, the ones the Dispatch merge already folded into its members too. */
export function nativeChatBotFoldCount(updates: readonly NativeChatMessage[]): number {
  return updates.reduce((sum, member) => sum + 1 + (member.mergedEvents?.length ?? 0), 0)
}

function foldSlot(
  members: readonly NativeChatMessageSlot[],
  typography: NativeChatTranscriptSlotsInput['typography']
): NativeChatMessageSlot {
  const head = members[0]!
  return {
    ...head,
    updates: members.map((member) => member.message),
    botUpdateKey: oldestId(head.message),
    trailingRun: members.some((member) => member.trailingRun),
    // Collapsed, a fold is one `h-6` line regardless of its members' body text.
    estimatedHeight: NATIVE_CHAT_ONE_LINE_ROW_PX * (typography?.spacingScale ?? 1)
  }
}

/** How drawn slots group: item asks draw as Needs you cards everywhere, and a bot's chat folds its
 *  background updates. */
export function nativeChatGroupedSlots(
  slots: readonly NativeChatTranscriptSlot[],
  input: Pick<
    NativeChatTranscriptSlotsInput,
    | 'botChat'
    | 'workers'
    | 'typography'
    | 'foldedRequestMail'
    | 'resolvedAskMessageIds'
    | 'timedRows'
    | 'unfoldBotUpdates'
    | 'frozenFoldBoundarySeq'
    | 'openingTailSeq'
    | 'openingTailIndex'
  >
): NativeChatTranscriptSlot[] {
  const withQuestions = slots.map((slot) => {
    if (slot.kind !== 'message' || !slot.drawsMessage || !slot.message.botItemNote) {
      return slot
    }
    const needsYou = nativeChatBotNoteAskedItems(slot.message.botItemNote)
    if (!needsYou.length) {
      return slot
    }
    if (input.botChat && input.resolvedAskMessageIds?.has(slot.message.id)) {
      return slot
    }
    const next = { ...slot, needsYou }
    return {
      ...next,
      estimatedHeight: nativeChatMessageSlotHeight(next.message, next, input.typography)
    }
  })
  if (!input.botChat) {
    return withQuestions
  }
  return nativeChatBotChatFolds(withQuestions, input.workers ?? [], input)
}

const NO_TIMED_ANCHORS: ReadonlySet<string | null> = new Set()

export function nativeChatBotTimedAnchors(
  messages: TimedRowMessages,
  timedRows: NativeChatTranscriptSlotsInput['timedRows']
): ReadonlySet<string | null> {
  if (!timedRows?.length) {
    return NO_TIMED_ANCHORS
  }
  const anchors = new Set<string | null>()
  for (const [, id] of anchorNativeChatTimedRows(messages, timedRows)) {
    anchors.add(id)
  }
  return anchors
}

export function isHiddenBotRequestMail(
  message: NativeChatMessage,
  foldedRequestMail: ReadonlySet<string> | undefined
): boolean {
  const ids = foldedRequestMail?.size ? mailNoticeMessageIds(message.from) : []
  return ids.length > 0 && ids.every((id) => foldedRequestMail?.has(id))
}

function dispatchOf(
  message: NativeChatMessage,
  workers: readonly OrchestrationSessionWorker[]
): string | undefined {
  return message.agentStartDispatchId ?? agentMessageSessionWorker(message, workers)?.dispatchId
}

/** Whether only its fading bar keeps this row from being an update. */
function fadesToUpdate(
  slot: NativeChatTranscriptSlot,
  workers: readonly OrchestrationSessionWorker[],
  timedAnchors: ReadonlySet<string | null>,
  resolvedAskMessageIds?: ReadonlySet<string>
): slot is NativeChatMessageSlot {
  return (
    slot.kind === 'message' &&
    slot.leaving === 'bar' &&
    !timedAnchors.has(slot.message.id) &&
    nativeChatSlotIsBotUpdate(
      { ...slot, leaving: undefined, status: undefined },
      workers,
      resolvedAskMessageIds
    )
  )
}

export function nativeChatCutZone(
  pos: NativeChatMessage['journalPosition'],
  {
    frozenFoldBoundarySeq,
    openingTailSeq,
    openingTailIndex
  }: Pick<
    NativeChatTranscriptSlotsInput,
    'frozenFoldBoundarySeq' | 'openingTailSeq' | 'openingTailIndex'
  >
): -1 | 0 | 1 | undefined {
  if (!pos) {
    return undefined
  }
  if (frozenFoldBoundarySeq !== undefined && pos.sequence < frozenFoldBoundarySeq) {
    return -1
  }
  if (
    openingTailSeq !== undefined &&
    (pos.sequence > openingTailSeq ||
      (pos.sequence === openingTailSeq && pos.index > (openingTailIndex ?? 0)))
  ) {
    return 1
  }
  return 0
}

/** Slots with each run of two or more updates folded into its first; a lone update stays plain. */
function nativeChatBotChatFolds(
  slots: readonly NativeChatTranscriptSlot[],
  workers: readonly OrchestrationSessionWorker[],
  cut: Pick<
    NativeChatTranscriptSlotsInput,
    | 'timedRows'
    | 'foldedRequestMail'
    | 'resolvedAskMessageIds'
    | 'unfoldBotUpdates'
    | 'typography'
    | 'frozenFoldBoundarySeq'
    | 'openingTailSeq'
    | 'openingTailIndex'
  > = {}
): NativeChatTranscriptSlot[] {
  const { timedRows, foldedRequestMail, resolvedAskMessageIds, unfoldBotUpdates, typography } = cut
  const timedAnchors = timedRows?.length
    ? nativeChatBotTimedAnchors(timedSlotMessages(slots), timedRows)
    : NO_TIMED_ANCHORS
  const result: NativeChatTranscriptSlot[] = []
  let members: NativeChatMessageSlot[] = []
  // Drawn updates with only a fading turn between them fold together once it is gone. A fold already
  // among them stays as it is, and the rest fade into it; with none, the first row turns into one.
  let last: NativeChatMessageSlot | undefined
  let lastAt = 0
  let crossed = false
  // Mail a request card shows only stood here for its bar, unless a card then moves up to it.
  let covered: { at: number; slot: NativeChatMessageSlot } | undefined
  let run: { at: number; slot: NativeChatMessageSlot }[] | undefined
  const settleRun = (): void => {
    if (!run) {
      return
    }
    const kept = run.find(({ slot }) => slot.updates) ?? run[0]
    // One worker's rows merge into the newest, which is no fold.
    const aboutOneWorker =
      new Set(run.map(({ slot }) => dispatchOf(slot.message, workers) ?? slot.message.id)).size ===
      1
    for (const { at, slot } of run) {
      if (at !== kept?.at) {
        // Without a fold's key, so the fold that takes it in keeps its own.
        result[at] = { ...slot, botUpdateKey: undefined, leaving: 'row' }
      } else if (!slot.updates && !aboutOneWorker) {
        const rows = run.map((member) => member.slot)
        result[at] = { ...foldSlot(rows, typography), replacesRow: true }
      }
    }
    run = undefined
  }
  const draw = (slot: NativeChatTranscriptSlot, update: boolean): void => {
    const at = result.push(slot) - 1
    const message = slot.kind === 'message' ? slot : undefined
    const bar = message?.leaving === 'bar'
    if (message?.leaving === 'row' || (bar && !message?.drawsMessage)) {
      crossed = true
      // Its card moves up to the last row that stays, which then folds with nothing.
      if (timedAnchors.has(message.message.id)) {
        if (covered) {
          result[covered.at] = covered.slot
        } else if (run?.at(-1)?.at === lastAt) {
          run.pop()
        }
        settleRun()
        last = covered = undefined
      }
      return
    }
    if (update && message && last && (crossed || bar)) {
      run ??= [{ at: lastAt, slot: last }]
      run.push({ at, slot: message })
    } else {
      settleRun()
    }
    last = update ? message : undefined
    lastAt = at
    covered = undefined
    crossed = bar
  }
  const flush = (): void => {
    if (members.length > 1) {
      draw(foldSlot(members, typography), true)
    } else if (members.length === 1) {
      const sole = members[0]!
      draw({ ...sole, botUpdateKey: oldestId(sole.message) }, true)
    }
    members = []
  }
  const hasCut = cut.frozenFoldBoundarySeq !== undefined || cut.openingTailSeq !== undefined
  let activeZone: -1 | 0 | 1 | undefined
  for (const slot of slots) {
    if (hasCut && slot.kind === 'message') {
      const zone = nativeChatCutZone(
        (slot.message.mergedEvents?.at(-1) ?? slot.message).journalPosition,
        cut
      )
      if (zone !== undefined) {
        if (activeZone !== undefined && zone !== activeZone) {
          flush()
          settleRun()
          last = covered = undefined
          crossed = false
        }
        activeZone = zone
      }
    }
    if (
      nativeChatSlotIsBotUpdate(slot, workers, resolvedAskMessageIds) &&
      !timedAnchors.has(slot.message.id)
    ) {
      if (!unfoldBotUpdates && isHiddenBotRequestMail(slot.message, foldedRequestMail)) {
        // The request card already shows this mail; skip it without splitting surrounding updates.
        continue
      }
      if (unfoldBotUpdates) {
        result.push({ ...slot, botUpdateKey: oldestId(slot.message) })
      } else {
        members.push(slot)
      }
      continue
    }
    flush()
    if (!unfoldBotUpdates && fadesToUpdate(slot, workers, timedAnchors, resolvedAskMessageIds)) {
      if (isHiddenBotRequestMail(slot.message, foldedRequestMail)) {
        covered = { at: result.length, slot }
        draw({ ...slot, leaving: 'row' }, true)
      } else {
        draw(slot, true)
      }
    } else {
      draw(slot, false)
    }
  }
  flush()
  settleRun()
  // A merged lead can keep its own slot for its turn's bar; the virtual list needs one key per row.
  const claimed = new Set(
    result.flatMap((slot) => (slot.kind === 'message' ? [slot.message.id] : []))
  )
  return result.map((slot) => {
    if (slot.kind !== 'message' || !slot.botUpdateKey || slot.botUpdateKey === slot.message.id) {
      return slot
    }
    if (claimed.has(slot.botUpdateKey)) {
      return { ...slot, botUpdateKey: slot.message.id }
    }
    claimed.add(slot.botUpdateKey)
    return slot
  })
}

/** Keep the already-drawn key when an older page joins a fold or an event merge replaces its lead. */
export function retainBotUpdateKeys(
  slots: NativeChatTranscriptSlot[],
  previous: readonly NativeChatTranscriptSlot[]
): void {
  const previousByMember = new Map<string, string>()
  const previousFolds = new Map<string, readonly NativeChatMessage[]>()
  for (const slot of previous) {
    if (slot.kind !== 'message' || !slot.botUpdateKey) {
      continue
    }
    if (slot.updates) {
      previousFolds.set(slot.botUpdateKey, slot.updates)
    }
    for (const member of slot.updates ?? [slot.message]) {
      for (const id of botUpdateMemberIds(member)) {
        previousByMember.set(id, slot.botUpdateKey)
      }
    }
  }
  const canonical = new Set(
    slots.flatMap((slot) => (slot.kind === 'message' ? [slot.botUpdateKey ?? slot.message.id] : []))
  )
  const used = new Set<string>()
  for (const [index, slot] of slots.entries()) {
    if (slot.kind !== 'message' || !slot.botUpdateKey) {
      continue
    }
    const key =
      (slot.updates ?? [slot.message])
        .flatMap(botUpdateMemberIds)
        .map((id) => previousByMember.get(id))
        .find(
          (id) =>
            id !== undefined && !used.has(id) && (id === slot.botUpdateKey || !canonical.has(id))
        ) ?? slot.botUpdateKey
    used.add(key)
    const oldUpdates = previousFolds.get(key)
    const updates =
      oldUpdates &&
      slot.updates?.length === oldUpdates.length &&
      oldUpdates.every((item, at) => item === slot.updates?.[at])
        ? oldUpdates
        : slot.updates
    if (key !== slot.botUpdateKey || updates !== slot.updates) {
      slots[index] = { ...slot, botUpdateKey: key, updates }
    }
  }
}
