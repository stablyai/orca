// Count only rendered rows: virtualized entries reserve height even when React would render null.

import type {
  NativeChatMessage,
  NativeChatSubagentEntry
} from '#shared/native-chat/native-chat-types'
import { automationHookId } from '#shared/automation-event-triggers'
import { nativeChatAutomationTurnKeys } from '#shared/native-chat/transcript/turns/native-chat-automation-turns'
import { nativeChatQuietAnswers } from '#shared/native-chat/transcript/turns/native-chat-acting-turns'
import { isNativeChatOrcaCard } from '#shared/native-chat/native-chat-orca-card'
import {
  nativeChatStoppedTurnKeys,
  type NativeChatTurnStatus
} from '#shared/native-chat/transcript/turns/native-chat-turn-status'
import { isAgentSessionReplyBoundary } from '#shared/agent-session/journal/agent-session-reply-boundary'
import { isNativeChatRowInLiveWorkingTurn } from '#shared/native-chat/transcript/turns/native-chat-live-turn-membership'
import { nativeChatTurnBarRows } from '#shared/native-chat/transcript/turns/native-chat-turn-grouping'
import {
  nativeChatTurnFold,
  nativeChatTurnFoldRow
} from '#shared/native-chat/transcript/folding/native-chat-turn-fold'
import { nativeChatRowRendersContent } from '#shared/native-chat/transcript/row-content/native-chat-row-content'
import { drawsNonSuppressedUsageLimitRow } from './native-chat-usage-limit-notice-row'
import { nativeChatMarkdownImageSources } from '../../markdown/native-chat-markdown-image-sources'
import { NATIVE_CHAT_SUBAGENT_HEAD_PX } from '../../viewport/virtualization/native-chat-row-height-estimate'
import { nativeChatMessageSlotHeight } from './native-chat-message-slot-height'
import type { NativeChatResolvedPrompt } from '#shared/native-chat/input/questions/native-chat-resolution-receipt'
import type { NativeChatTurnDiff } from '#shared/native-chat/tools/native-chat-turn-diffs'
import { nativeChatUnsettledTurnKey } from '#shared/native-chat/tools/native-chat-turn-diffs'
import type { NativeChatOpenedPullRequest } from '#shared/native-chat/tools/native-chat-opened-pull-requests'
import type { NativeChatSubagentHead } from '../../subagents/native-chat-subagent-scope'
import { compareNativeChatDisplayMessages as compareMessages } from '#shared/native-chat/transcript/messages/native-chat-message-order'
import { isImageOperation } from '#shared/native-chat/transcript/images/native-chat-generated-image'
import {
  nativeChatRowRendersProse,
  nativeChatRowSpeaksOrActs
} from '#shared/native-chat/transcript/folding/native-chat-trailing-run'
import { nativeChatTranscriptWorkRuns } from '../../tools/runs/native-chat-transcript-work-runs'
import { nativeChatImageViewSlots } from './native-chat-image-view-slots'
import { nativeChatGroupedSlots, type BotChatSlotFields } from './native-chat-bot-chat-folds'
import {
  markNativeChatActivityJoins,
  markNativeChatReplyBlockEnd,
  markNativeChatTurnContinuations
} from './native-chat-activity-row-joins'
import {
  nativeChatAgentRowHasImages,
  nativeChatAgentRowWords
} from '../../messages/rows/native-chat-message-row-words'

import type { NativeChatTranscriptSlotsInput } from './native-chat-transcript-input'
import {
  nativeChatSlotOffersFork,
  type NativeChatSideChatForkPoint
} from '../../messages/actions/native-chat-side-chat-fork-point'
import { chargeNativeChatResponseControls } from './native-chat-response-controls-height'
import { markNativeChatTurnBarJoins } from './native-chat-turn-bar-joins'
import {
  createNativeChatFoldSections,
  markNativeChatFoldSections,
  type NativeChatFoldSection
} from './native-chat-fold-sections'
import {
  nativeChatBotIntroTurn,
  nativeChatRowAsDrawn,
  nativeChatShownRows,
  placeNativeChatLeavingLines,
  unsettleNativeChatLeavingTurns
} from './native-chat-quiet-turn-rows'
import type { NativeChatLiveLine } from '#shared/native-chat/transcript/row-content/native-chat-live-line'
import { isNativeChatThought } from '#shared/native-chat/transcript/row-content/native-chat-narration'
import { nativeChatUndrawnAnswerSlots } from './native-chat-undrawn-quiet-answers'
import type { Translate } from '../../../../i18n/use-translate'

export type NativeChatTranscriptSlot = NativeChatMessageSlot | NativeChatSubagentHeadSlot

/** Opens a subagent no loaded roster row names, at its first row. */
export type NativeChatSubagentHeadSlot = {
  kind: 'subagent'
  agentId: string
  /** The conversation turn the head sits in, so the outline rail can place it. */
  turnKey: string | undefined
  /** The roster's entry for the agent; absent when no roster names it. */
  entry: NativeChatSubagentEntry | undefined
  estimatedHeight: number
}

export type NativeChatMessageSlot = {
  kind: 'message'
  message: NativeChatMessage
  turnKey: string | undefined
  /** The row's own turn is the one still running, so its tools stay live. */
  activeTurnIsWorking: boolean
  /** Only newer speech/actions settle the trailing run; reasoning stays in the batch. */
  trailingRun: boolean
  /** Resolved approval/question stands in for the message it answered. */
  receipt: NativeChatResolvedPrompt | undefined
  /** Turn timing shown under this row, already filtered to "should render". */
  status: NativeChatTurnStatus | undefined
  /** Provider-opened turns have no prompt; draw their bar at the turn position. */
  statusAbove?: boolean
  /** The bar sits right above a work or compaction row, which it draws close under it. */
  barJoinsBelow?: boolean
  /** In a quiet turn that just settled, what fades out and then goes: the row, or only its bar. */
  leaving?: 'row' | 'bar'
  /** On such a turn's last slot: the live line it ended under, which goes with it. */
  leavingLine?: NativeChatLiveLine
  /** A fading row right under one of its turn that stays: it holds the small gap between them. */
  joinsStaying?: boolean
  /** Fold prose/tools behind turn status while retaining work that outlives the turn. */
  folded: boolean
  section?: NativeChatFoldSection
  hasSections?: boolean
  startsSection?: boolean
  endsSection?: boolean
  /** The failed call its closed turn keeps below its words, which joins their row. */
  keptFailure?: boolean
  /** False when only turn chrome draws: empty/folded rows or reasoning owned by the live line. */
  drawsMessage: boolean
  /** Whether this row's turn hides anything, so its status row offers a caret. */
  turnFolds: boolean
  /** The agent's next row in the same turn follows directly, so the two sit close. */
  continuesTurn?: boolean
  /** That next step is an item row, which joins only when no card (an approval) stands between. */
  continuesIntoItem?: boolean
  /** Of a row that continues its turn: its last part still ends a block (its bar, or an open turn's
   *  work right above the reply), so the next step keeps the gap the block gives it. */
  endsBlock?: boolean
  /** Its turn opens with an automation's row, which stands for a quiet reply. */
  inAutomationTurn?: boolean
  /** In a quiet turn Find brings back, whose reply draws as stored. */
  quietTurnFound?: boolean
  /** Its turn did something others see, such as changing an item or posting. */
  inActingTurn?: boolean
  /** In a turn: whether this row holds its response actions, even when tools or thoughts follow:
   *  the last drawn response with words, else the last with images. Absent outside a turn. */
  endsResponse?: boolean
  /** This response is the newest one in the conversation. */
  latestResponse?: boolean
  turnDiff: NativeChatTurnDiff | undefined
  /** Pull requests this row's turn opened, drawn after it. */
  openedPullRequests?: readonly NativeChatOpenedPullRequest[]
  estimatedHeight: number
  /** Members of an unbroken work run, with message as its head. */
  workRun?: readonly NativeChatMessage[]
  /** Image inspections sharing a single preview strip, in journal order. */
  imageViewIds?: readonly string[]
  /** Consecutive quiet item notes drawn close together, with message as the first. */
  itemNotes?: readonly NativeChatMessage[]
  /** Opens on an activity row right below the slot before's: drawn 4 px below it, not a row gap below. */
  followsActivity?: boolean
} & BotChatSlotFields

const NO_SUBAGENT_HEADS: readonly NativeChatSubagentHead[] = []
const NO_OPEN_TURNS: ReadonlySet<string> = new Set()

export function buildNativeChatTranscriptSlots(
  input: NativeChatTranscriptSlotsInput,
  t?: Translate
): NativeChatTranscriptSlot[] {
  return buildNativeChatTranscript(input, t).slots
}

/** The transcript's slots and, when asked (`forkOffer`), where a side chat forks. */
export function buildNativeChatTranscript(
  input: NativeChatTranscriptSlotsInput,
  t?: Translate
): {
  slots: NativeChatTranscriptSlot[]
  forkPoint: NativeChatSideChatForkPoint | null
  /** Room for the live line stays while a working turn draws none. */
  owesLineSpace: boolean
  /** Settled quiet turns, drawn or still fading out. */
  quietTurnKeys: ReadonlySet<string>
  /** The closed turn that hides this loaded message, if one does. */
  foldedTurnOf: (messageId: string) => string | undefined
} {
  const {
    imageSources = nativeChatMarkdownImageSources,
    unresolvedRowIds,
    typography,
    turnKeys,
    liveTurnKey,
    receipts,
    turnStatuses,
    turnDiffs,
    openedPullRequests: openedPullRequestsByTurn,
    expandedTurnKeys,
    subagentHeads = NO_SUBAGENT_HEADS,
    liveThoughtIds,
    forkOffer,
    usageLimitNoticeDraws
  } = input
  const liveThoughts = new Set(liveThoughtIds)
  const settledTurnKeys = new Set(
    Object.entries(turnStatuses.completedByTurn)
      .filter(([, status]) => status.workedSeconds != null)
      .map(([turnKey]) => turnKey)
  )
  if (input.cutTurnKey !== undefined && input.cutTurnKey !== liveTurnKey) {
    settledTurnKeys.add(input.cutTurnKey)
  }
  const { quiet, leaving, messages } = nativeChatShownRows(input, settledTurnKeys, imageSources)
  unsettleNativeChatLeavingTurns(settledTurnKeys, leaving)
  const automationTurns = nativeChatAutomationTurnKeys(messages, turnKeys)
  const quietAnswers = nativeChatQuietAnswers(messages, turnKeys, {
    changedFiles: (turnKey) => turnDiffs.has(turnKey),
    // Find shows a bot's replies as stored, so only the exact marker is replaced.
    botAnswers: input.botAnswers && !input.unfoldBotUpdates
  })
  const { actingTurns, markerAnswers } = quietAnswers
  const working = input.isWorking || input.lifecycleWorking
  const unsettledTurnKey = nativeChatUnsettledTurnKey(liveTurnKey, working, input.queueSendsNext)
  const workingRows = messages.map((message, index) =>
    isNativeChatRowInLiveWorkingTurn(
      turnKeys[index],
      liveTurnKey,
      working,
      unresolvedRowIds?.has(message.id)
    )
  )
  const undrawn = nativeChatUndrawnAnswerSlots(input, messages, {
    ...quietAnswers,
    automationTurns,
    workingRows,
    hidden: quiet.rows,
    leaving
  })
  // Liveness follows the turn frontier, not a call’s stale running flag; undrawn answers are no frontier.
  const speaksOrActs = (current: NativeChatMessage, index: number) => {
    const row = nativeChatRowAsDrawn(leaving, current, index)
    return nativeChatRowSpeaksOrActs(row, nativeChatRowRendersProse(row), receipts)
  }
  const frontier = messages.findLastIndex(speaksOrActs)
  const trailingRunIndex = undrawn.rows.has(frontier)
    ? messages.findLastIndex((row, i) => !undrawn.rows.has(i) && speaksOrActs(row, i))
    : frontier
  // Share row rendering facts with fold selection so answer detection agrees with visible prose.
  const foldRows = messages.map((message, index) =>
    nativeChatTurnFoldRow(
      message,
      turnKeys[index],
      receipts.get(message.id),
      input.botAnswers,
      input.showsMcpApp
    )
  )
  const sections =
    input.expandedSections && !input.unfoldBotUpdates
      ? createNativeChatFoldSections(input.expandedSections, input.cutTurnKey)
      : undefined
  const { foldedRows, foldableTurnKeys, keptFailures } = nativeChatTurnFold({
    rows: foldRows,
    markerAnswers,
    settledTurnKeys,
    stoppedTurnKeys: new Set(nativeChatStoppedTurnKeys(turnStatuses.completedByTurn)),
    // Keep the same range boundaries when a whole turn is open.
    expandedTurnKeys: sections ? NO_OPEN_TURNS : expandedTurnKeys
  })
  const bars = nativeChatTurnBarRows(messages, turnKeys)
  const introTurn = nativeChatBotIntroTurn(input, messages)
  // Turn rows can interleave with other prompts; emit one rollup after their last row.
  const lastRowByTurn = new Map<string, number>()
  turnKeys.forEach((turnKey, index) => {
    if (turnKey !== undefined) {
      lastRowByTurn.set(turnKey, index)
    }
  })
  const slots: NativeChatTranscriptSlot[] = []
  let nextHead = 0
  /** Heads whose first row comes before `message`; undefined flushes the rest. */
  const pushHeadsBefore = (message: NativeChatMessage | undefined): void => {
    for (; nextHead < subagentHeads.length; nextHead += 1) {
      const head = subagentHeads[nextHead]!
      if (message !== undefined && compareMessages(head.first.message, message) >= 0) {
        return
      }
      slots.push({
        kind: 'subagent',
        agentId: head.agentId,
        turnKey: head.first.turnKey,
        entry: head.entry,
        estimatedHeight: NATIVE_CHAT_SUBAGENT_HEAD_PX * (typography?.spacingScale ?? 1)
      })
    }
  }
  for (const [index, current] of messages.entries()) {
    const message = nativeChatRowAsDrawn(leaving, current, index)
    if (!input.unfoldBotUpdates && quiet.rows.has(index)) {
      continue
    }
    pushHeadsBefore(message)
    const turnKey = turnKeys[index]
    if (isAgentSessionReplyBoundary(message)) {
      markNativeChatReplyBlockEnd(slots.at(-1), turnKey)
    }
    const receipt = receipts.get(message.id)
    const bar = turnKey === undefined || turnKey === introTurn ? undefined : bars.get(turnKey)
    // A turn's bar draws at its first row, so a message folded into it (a steer) carries none.
    const status =
      turnKey === undefined || bar?.index !== index || quiet.turns.has(turnKey)
        ? undefined
        : turnKey === liveTurnKey
          ? (turnStatuses.active ?? undefined)
          : (turnStatuses.completedByTurn[turnKey] ?? undefined)
    const endsTurn = turnKey !== undefined && lastRowByTurn.get(turnKey) === index
    const turnDiff = endsTurn && turnKey !== unsettledTurnKey ? turnDiffs.get(turnKey) : undefined
    const openedPullRequests = endsTurn ? openedPullRequestsByTurn?.get(turnKey) : undefined
    const canDraw =
      !undrawn.rows.has(index) &&
      message.mergedInto === undefined &&
      (isNativeChatOrcaCard(message) || nativeChatRowRendersContent(message.blocks)) &&
      drawsNonSuppressedUsageLimitRow(message, usageLimitNoticeDraws) &&
      !liveThoughts.has(message.id)
    const foldable = !input.unfoldBotUpdates && foldedRows.has(index)
    const turnOpen = turnKey !== undefined && expandedTurnKeys.has(turnKey)
    const section = sections?.sectionFor(
      index,
      message,
      foldRows[index]!,
      foldable && canDraw && !receipt,
      turnOpen,
      slots.at(-1)
    )
    const folded = undrawn.rows.has(index) || (foldable && !turnOpen && !section?.expanded)
    const drawsRow = receipt !== undefined || (canDraw && !folded)
    const showsSection = section && (section.expanded || section.id === message.id)
    if (drawsRow || showsSection || status || turnDiff || openedPullRequests) {
      const saved = input.botChat ? message.automationSaved?.automation : undefined
      const webhookSetupCard = saved && !saved.once && automationHookId(saved) !== null
      const slot: NativeChatMessageSlot = {
        kind: 'message',
        message,
        turnKey,
        activeTurnIsWorking: workingRows[index]!,
        // Words end once an undrawn answer follows them; a tool run above one stays live.
        trailingRun:
          index === trailingRunIndex &&
          (index === frontier || message.blocks.at(-1)?.type !== 'text'),
        receipt,
        status: status ?? undefined,
        statusAbove: bar?.above === true && status !== undefined,
        folded,
        ...(showsSection && { section }),
        drawsMessage: drawsRow,
        turnFolds: turnKey !== undefined && foldableTurnKeys.has(turnKey),
        ...(webhookSetupCard && { webhookSetupCard }),
        ...(keptFailures.has(index) && !turnOpen && { keptFailure: true }),
        ...(turnKey !== undefined && automationTurns.has(turnKey) && { inAutomationTurn: true }),
        ...(turnKey !== undefined && actingTurns.has(turnKey) && { inActingTurn: true }),
        turnDiff,
        openedPullRequests,
        estimatedHeight: nativeChatMessageSlotHeight(
          message,
          {
            receipt,
            status: status ?? undefined,
            turnDiff,
            openedPullRequests,
            folded,
            webhookSetupCard
          },
          typography
        )
      }
      // Marked last: rows that stay then share one shape, or every later list builds slower.
      if (!input.unfoldBotUpdates && leaving.rows.has(index)) {
        slot.leaving = 'row'
      } else if (status !== undefined && leaving.turns.has(turnKey!)) {
        slot.leaving = 'bar'
      }
      if (input.unfoldBotUpdates && (quiet.rows.has(index) || leaving.rows.has(index))) {
        slot.quietTurnFound = true
      }
      slots.push(slot)
    }
  }
  pushHeadsBefore(undefined)
  // A strip can lead a run when a command followed its last image.
  const strips = nativeChatImageViewSlots(slots, input)
  const drawn = nativeChatGroupedSlots(
    nativeChatTranscriptWorkRuns(strips, typography, input.shownPauses),
    input
  )
  placeNativeChatLeavingLines(drawn, leaving)
  if (sections) {
    markNativeChatFoldSections(drawn, sections.heads, typography?.spacingScale ?? 1)
  }
  // One action holder per turn: its last drawn response with words, else (when folding hid them)
  // its last drawn image response. Tools and thoughts never hold them.
  const lastWordsByTurn = new Map<string, NativeChatMessageSlot>()
  const lastImageByTurn = new Map<string, NativeChatMessageSlot>()
  let newestOffered: NativeChatMessageSlot | undefined
  /** The live turn's last drawn row. */
  let lastLive: NativeChatMessageSlot | undefined
  for (const slot of drawn) {
    if (slot.kind !== 'message') {
      continue
    }
    if (slot.leaving === 'row') {
      slot.activeTurnIsWorking = true
    }
    if (
      forkOffer &&
      (!slot.section || slot.drawsMessage) &&
      nativeChatSlotOffersFork(slot, forkOffer)
    ) {
      newestOffered = slot
    }
    if (slot.drawsMessage && slot.turnKey === liveTurnKey) {
      lastLive = slot
    }
    if (slot.turnKey === undefined) {
      continue
    }
    slot.endsResponse = false
    if (!slot.drawsMessage || slot.message.role !== 'assistant' || slot.turnKey === introTurn) {
      continue
    }
    if (
      !slot.message.blocks.some(isImageOperation) &&
      nativeChatAgentRowWords(slot.message, t).length > 0
    ) {
      lastWordsByTurn.set(slot.turnKey, slot)
    } else if (nativeChatAgentRowHasImages(slot.message, t)) {
      lastImageByTurn.set(slot.turnKey, slot)
    }
  }
  for (const slot of lastWordsByTurn.values()) {
    slot.endsResponse = true
  }
  for (const [turnKey, slot] of lastImageByTurn) {
    if (!lastWordsByTurn.has(turnKey)) {
      slot.endsResponse = true
    }
  }
  const latestResponse = drawn.findLast(
    (slot) =>
      slot.kind === 'message' &&
      slot.drawsMessage &&
      slot.leaving !== 'row' &&
      !slot.receipt &&
      slot.message.role === 'assistant' &&
      (slot.endsResponse === true ||
        (slot.endsResponse === undefined && nativeChatAgentRowWords(slot.message, t).length > 0))
  )
  if (latestResponse?.kind === 'message' && !undrawn.inLaterTurn(latestResponse)) {
    latestResponse.latestResponse = true
  }
  // A settled turn the reader has not opened shows only what it keeps (subagent and task rows) above its answer.
  markNativeChatTurnContinuations(
    drawn,
    (turnKey) => !settledTurnKeys.has(turnKey) || expandedTurnKeys.has(turnKey),
    typography
  )
  if (input.inSubagentSheet !== true) {
    chargeNativeChatResponseControls(drawn, typography)
  }
  markNativeChatActivityJoins(drawn, typography)
  markNativeChatTurnBarJoins(drawn, typography)
  return {
    slots: drawn,
    quietTurnKeys: leaving.turns.size ? new Set([...quiet.turns, ...leaving.turns]) : quiet.turns,
    foldedTurnOf: (messageId) => {
      const index = messages.findIndex(({ id }) => id === messageId)
      return !input.unfoldBotUpdates && (sections?.hidden ?? foldedRows).has(index)
        ? turnKeys[index]
        : undefined
    },
    forkPoint: forkOffer ? undrawn.forkPoint(newestOffered, forkOffer, working) : null,
    // An undrawn answer takes no line's place, so there the room is owed only under a row the line
    // stood under: it stands in the bar until the first output, and a thought's row took its place.
    owesLineSpace:
      !(undrawn.rows.has(frontier) && workingRows[frontier]) ||
      (lastLive?.workRun ?? [lastLive?.message]).some(
        (row) => row !== undefined && row.role !== 'user' && !isNativeChatThought(row)
      )
  }
}
