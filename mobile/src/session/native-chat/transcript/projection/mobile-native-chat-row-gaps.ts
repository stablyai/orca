// The list owns the space between rows: a row draws no space outside itself, and the gap above it
// comes from what the row before it draws last and what it draws first.
import * as Chat from '../../../../../../src/shared/native-chat/native-chat-types'
import { splitNativeChatBlocks } from '../../../../../../src/shared/native-chat/tools/native-chat-tool-fold'
import { nativeChatAskRunBlocks } from '../../../../../../src/shared/native-chat/input/questions/native-chat-ask-row'
import { isNativeChatThought } from '../../../../../../src/shared/native-chat/transcript/row-content/native-chat-narration'
import {
  deriveNativeChatRowContent,
  isBlankTextBlock
} from '../../../../../../src/shared/native-chat/transcript/row-content/native-chat-row-content'
import { withoutSubagentGroupTwins } from '../../../../../../src/shared/native-chat/transcript/subagents/native-chat-subagent-summary'
import { withoutBackgroundTaskRows } from '../../../../../../src/shared/native-chat/input/task-lists/native-chat-background-task-row'
import { nativeChatWorkRunEntries } from '../../../../../../src/shared/native-chat/transcript/folding/native-chat-work-run'
import {
  nativeChatBotCardOf,
  nativeChatBotMessageCardOf
} from '../../../../../../src/shared/native-chat/bot-cards/native-chat-bot-card-kind'
import { nativeChatMessageDrawsOneLineRow } from '../../../../../../src/shared/native-chat/transcript/events/native-chat-activity-rows'
import { isNativeChatProviderTurnStart } from '../../../../../../src/shared/native-chat/transcript/turns/native-chat-provider-turn-start'
import { isAgentSessionReplyBoundary } from '../../../../../../src/shared/agent-session/journal/agent-session-reply-boundary'
import { isTaskListControlFrameMessage } from '../../../../../../src/shared/native-chat/input/task-lists/native-chat-task-list-frames'
import { nativeChatNoticeBlock } from '../../../../../../src/shared/native-chat/transcript/notices/native-chat-notice'
import type { BotItemNoteView } from '../../../../../../src/shared/bots/items/bot-item-note'
import { nativeChatBotNoteAskedItems } from '../../../../../../src/shared/native-chat/transcript/bot-chat/native-chat-bot-chat-rows'
import { rowDrawsNothing } from '../../../../../../src/shared/bots/items/bot-item-note-runs'
import type { MobileNativeChatTurnLineSide } from '../turn-state/mobile-native-chat-turn-line-sides'
import { spacing } from '../../../../theme/mobile-theme'
import {
  mobileNativeChatNoticeDrawsBoundary,
  mobileNativeChatNoticeDrawsLine
} from '../notices/mobile-native-chat-boundary-notice'

/** What a row draws at one of its edges: a one-line row, the agent's words, the Copy and ⋯ that close
 *  them, a card, your message, or a boundary in the conversation. */
type MobileNativeChatEdge = 'line' | 'prose' | 'actions' | 'card' | 'you' | 'boundary'
type MobileNativeChatEdges = { top: MobileNativeChatEdge; bottom: MobileNativeChatEdge }

export const MOBILE_NATIVE_CHAT_GAP = {
  /** One-line rows stack on their 32 pt pitch. */
  stack: 0,
  inTurn: spacing.sm,
  /** Two runs of the agent's words read as paragraphs. */
  paragraph: spacing.md,
  afterYou: spacing.lg,
  /** Around a card or a boundary. */
  card: spacing.lg,
  newTurn: spacing.xxl
} as const

export function mobileNativeChatGap(
  above: MobileNativeChatEdge | null,
  below: MobileNativeChatEdge,
  opensTurn = false
): number {
  if (above === null) {
    return 0
  }
  if (below === 'you' || opensTurn) {
    return MOBILE_NATIVE_CHAT_GAP.newTurn
  }
  if (above === 'boundary' || below === 'boundary') {
    return MOBILE_NATIVE_CHAT_GAP.card
  }
  if (above === 'you') {
    return MOBILE_NATIVE_CHAT_GAP.afterYou
  }
  if (above === 'line' && below === 'line') {
    return MOBILE_NATIVE_CHAT_GAP.stack
  }
  if (above === 'card' || below === 'card') {
    return MOBILE_NATIVE_CHAT_GAP.card
  }
  return (above === 'prose' || above === 'actions') && below === 'prose'
    ? MOBILE_NATIVE_CHAT_GAP.paragraph
    : MOBILE_NATIVE_CHAT_GAP.inTurn
}

/** A message row's two parts, as `MobileNativeChatMessage` draws them: what leads (words, a card, a
 *  notice, your bubble) and whether one-line rows follow it (shell runs, an ask, the tool run). */
type MobileNativeChatRowParts = { lead: MobileNativeChatEdge | null; lines: boolean }

export function mobileNativeChatRowParts(
  message: Chat.NativeChatMessage,
  workRun?: readonly Chat.NativeChatMessage[],
  toolsFolded = false
): MobileNativeChatRowParts {
  const isReasoning = isNativeChatThought(message)
  if (isReasoning && !workRun) {
    return { lead: 'line', lines: false }
  }
  const agentFrom = message.role === 'user' || message.agentStart ? message.from : undefined
  const { prose, tools: ownTools } = splitNativeChatBlocks(message.blocks)
  const { asks, work } = nativeChatAskRunBlocks(ownTools)
  const tools = workRun ? nativeChatWorkRunEntries(workRun).blocks : work
  const backgroundTasks = isReasoning
    ? []
    : deriveNativeChatRowContent(message.blocks).backgroundTasks
  const lines = backgroundTasks.length > 0 || asks.length > 0 || (!toolsFolded && tools.length > 0)
  if (agentFrom || nativeChatMessageDrawsOneLineRow(message)) {
    return { lead: 'line', lines }
  }
  if (message.role === 'user') {
    return { lead: 'you', lines }
  }
  const drawnProse = isReasoning
    ? []
    : withoutSubagentGroupTwins(
        backgroundTasks.length > 0 ? withoutBackgroundTaskRows(prose) : prose
      )
  // A row whose only words were blank or a task's plain-text twin leads with nothing.
  if (drawnProse.every(isBlankTextBlock)) {
    return { lead: null, lines }
  }
  // A subagent's row draws as a one-line row, in a reply or a roster notice alike.
  if (drawnProse.every(Chat.isSubagentGroupBlock)) {
    return { lead: 'line', lines }
  }
  if (message.role !== 'system') {
    return { lead: 'prose', lines }
  }
  return {
    lead: mobileNativeChatNoticeDrawsBoundary(drawnProse, message.id)
      ? 'boundary'
      : mobileNativeChatNoticeDrawsLine(drawnProse, message.id)
        ? 'line'
        : 'card',
    lines
  }
}

function mobileNativeChatPartsEdges(
  { lead, lines }: MobileNativeChatRowParts,
  actions: boolean
): MobileNativeChatEdges | null {
  const top = lead ?? (lines ? 'line' : null)
  if (top === null) {
    return null
  }
  // Copy and ⋯ close the agent's words, whatever ran under them.
  const bottom = lead === 'prose' && actions ? 'actions' : lines ? 'line' : top
  return { top, bottom }
}

type MobileNativeChatRowShape = {
  message: Chat.NativeChatMessage
  turnKey?: string
  /** Folded, joined into a run, quiet, or drawn as nothing. */
  hidden: boolean
  bar: MobileNativeChatTurnLineSide | undefined
  diff: boolean
  receipt: boolean
  workRun: readonly Chat.NativeChatMessage[] | undefined
  /** Its steps fold into its collapsed turn's line. */
  toolsFolded?: boolean
  /** The reply draws its copy and ⋯. */
  actions: boolean
  liveReasoning: boolean
  /** A note's reply says what it changed, so only its questions draw. */
  othersInReply?: boolean
}

/** A bot's notes and its reports of something done: a line each, whatever the shared table calls them. */
function drawsBotLine(notice: Chat.NativeChatTextBlock): boolean {
  const kind = nativeChatBotCardOf(notice)?.kind
  return (
    kind === 'memoryUpdated' ||
    kind === 'botRequest' ||
    kind === 'sentSessionRequest' ||
    [notice.botContext, notice.tidyUp, notice.lookAroundOff, notice.tidyUpOff].some(Boolean)
  )
}

/** Whether a note still asks the owner something, as of each item's last event. */
function nativeChatBotNoteWaits(note: BotItemNoteView): boolean {
  return nativeChatBotNoteAskedItems(note).some(
    ({ uid }) => note.entries.findLast((entry) => entry.uid === uid)?.status === 'needs_you'
  )
}

/** Whether a note draws a line besides its open questions: each other item, unless its reply says
 *  them, and each question that no longer waits. */
function nativeChatBotNoteDrawsLines(note: BotItemNoteView, othersInReply: boolean): boolean {
  const asked = new Set(nativeChatBotNoteAskedItems(note).map(({ uid }) => uid))
  return note.entries.some(({ uid }) =>
    asked.has(uid)
      ? note.entries.findLast((entry) => entry.uid === uid)?.status !== 'needs_you'
      : !othersInReply
  )
}

/** What the row's own content draws first and last, without its turn bar or diff; null: nothing. */
function mobileNativeChatContentEdges(
  row: Omit<MobileNativeChatRowShape, 'hidden' | 'bar' | 'diff'>
): MobileNativeChatEdges | null {
  const { message } = row
  if (row.receipt) {
    return { top: 'line', bottom: 'line' }
  }
  if (
    message.orcaNotice === 'card-answer' ||
    (message.orcaNotice === 'took-over' && !message.tookOver) ||
    isNativeChatProviderTurnStart(message) ||
    isAgentSessionReplyBoundary(message) ||
    isTaskListControlFrameMessage(message)
  ) {
    return null
  }
  if (
    message.orcaNotice === 'bot-created' ||
    (message.orcaNotice === 'took-over' && !message.tookOver?.goal)
  ) {
    return { top: 'boundary', bottom: 'boundary' }
  }
  const notice = message.role === 'system' ? nativeChatNoticeBlock(message.blocks) : undefined
  if (notice && drawsBotLine(notice)) {
    return { top: 'line', bottom: 'line' }
  }
  if (message.botItemNote) {
    // Its questions are cards, above a line each for the rest.
    const asks = nativeChatBotNoteWaits(message.botItemNote)
    const others = nativeChatBotNoteDrawsLines(message.botItemNote, row.othersInReply === true)
    return { top: asks ? 'card' : 'line', bottom: asks && !others ? 'card' : 'line' }
  }
  const card = nativeChatBotMessageCardOf(message)
  if (card) {
    return card.kind === 'toolAdded' || nativeChatMessageDrawsOneLineRow(message)
      ? { top: 'line', bottom: 'line' }
      : { top: 'card', bottom: 'card' }
  }
  if (isNativeChatThought(message) && !row.workRun) {
    const draws =
      deriveNativeChatRowContent(message.blocks).markdown.trim().length > 0 && !row.liveReasoning
    return draws ? { top: 'line', bottom: 'line' } : null
  }
  const edges = mobileNativeChatPartsEdges(
    mobileNativeChatRowParts(message, row.workRun, row.toolsFolded),
    row.actions
  )
  return edges && message.orcaNotice === 'took-over' ? { ...edges, top: 'boundary' } : edges
}

/** The row's edges with its turn bar and diff; null when it draws nothing. */
function mobileNativeChatRowEdges(row: MobileNativeChatRowShape): MobileNativeChatEdges | null {
  const content = row.hidden ? null : mobileNativeChatContentEdges(row)
  const top =
    row.bar === 'above' ? 'line' : (content?.top ?? (row.bar ? 'line' : row.diff ? 'card' : null))
  const bottom = row.diff
    ? 'card'
    : row.bar === 'below'
      ? 'line'
      : (content?.bottom ?? (row.bar ? 'line' : null))
  return top && bottom ? { top, bottom } : null
}

const NO_FOLDED_TOOLS: ReadonlySet<number> = new Set()

export type MobileNativeChatRowGaps = {
  /** The gap above each drawn row after the first, by row index. */
  above: ReadonlyMap<number, number>
  /** The gap between a row's turn line and the rest of the row, by row index. */
  turnLine: ReadonlyMap<number, number>
  /** What each drawn row draws last, by row index. */
  bottoms: ReadonlyMap<number, MobileNativeChatEdge>
  /** Kept rows whose steps fold into their collapsed turn's line. */
  toolsFolded: ReadonlySet<number>
}

export function mobileNativeChatRowGaps(
  count: number,
  shapeAt: (index: number) => MobileNativeChatRowShape,
  opensTurn: (index: number) => boolean
): MobileNativeChatRowGaps {
  const above = new Map<number, number>()
  const turnLine = new Map<number, number>()
  const bottoms = new Map<number, MobileNativeChatEdge>()
  let toolsFolded: Set<number> | null = null
  let last: MobileNativeChatEdge | null = null
  let lastDrawn = -1
  let lastTurn: string | undefined
  let replyEnded = false
  for (let index = 0; index < count; index++) {
    const shape = shapeAt(index)
    if (shape.toolsFolded && !shape.hidden) {
      toolsFolded ??= new Set()
      toolsFolded.add(index)
    }
    const edges =
      shape.hidden && !shape.bar && !shape.diff
        ? null
        : rowDrawsNothing(shape.message) && !shape.bar && !shape.diff && !shape.receipt
          ? null
          : mobileNativeChatRowEdges(shape)
    if (!edges) {
      if (shape.turnKey === lastTurn && (last === 'prose' || last === 'actions')) {
        replyEnded ||= isAgentSessionReplyBoundary(shape.message)
        // The footer can own a live thought until it settles into a row.
        if (replyEnded && index === count - 1) {
          bottoms.set(lastDrawn, 'boundary')
        }
      }
      continue
    }
    const content = shape.bar && !shape.hidden ? mobileNativeChatContentEdges(shape) : null
    if (content) {
      turnLine.set(
        index,
        shape.bar === 'above'
          ? mobileNativeChatGap('line', content.top)
          : mobileNativeChatGap(shape.bar === 'within' ? content.top : content.bottom, 'line')
      )
    }
    const previous = replyEnded && shape.turnKey === lastTurn ? 'boundary' : last
    const gap = mobileNativeChatGap(previous, edges.top, opensTurn(index))
    if (gap > 0) {
      above.set(index, gap)
    }
    bottoms.set(index, edges.bottom)
    last = edges.bottom
    lastDrawn = index
    lastTurn = shape.turnKey
    replyEnded = false
  }
  return { above, turnLine, bottoms, toolsFolded: toolsFolded ?? NO_FOLDED_TOOLS }
}

/** The gap above the live line or an unshown ask: under the last row the list draws. */
export function mobileNativeChatFooterGap(
  listMessages: readonly Chat.NativeChatMessage[],
  indexById: ReadonlyMap<string, number> | null,
  bottoms: ReadonlyMap<number, MobileNativeChatEdge>
): number {
  for (let at = listMessages.length - 1; at >= 0; at--) {
    const bottom = bottoms.get(indexById?.get(listMessages[at]!.id) ?? at)
    if (bottom) {
      return mobileNativeChatGap(bottom, 'line')
    }
  }
  return 0
}

/** The gap between a row's own lines and the turn diff under them; none when the diff is all it draws,
 *  since the list's gap above the row already spaces it. */
export function mobileNativeChatTurnDiffGap(row: Omit<MobileNativeChatRowShape, 'diff'>): number {
  const content = row.hidden ? null : mobileNativeChatContentEdges(row)
  const above = row.bar === 'below' ? 'line' : (content?.bottom ?? (row.bar ? 'line' : null))
  return above ? mobileNativeChatGap(above, 'card') : 0
}
