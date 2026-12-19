import { nativeChatProseToMarkdown } from '../../../../../../shared/native-chat/transcript/row-content/native-chat-prose'
// Keep estimates arithmetic over cached metrics; per-measurement block scans would traverse the whole transcript.

import { agentMessageIsCompact } from '../../../../../../shared/agent-session/view/messages/agent-message-presentation'
import { nativeChatMessageDrawsOneLineRow } from '../../../../../../shared/native-chat/transcript/events/native-chat-activity-rows'
import type { NativeChatMessage } from '../../../../../../shared/native-chat/native-chat-types'
import { withoutSentImagePromptMarkers } from '../../../../../../shared/native-chat/transcript/images/native-chat-sent-image-prompt-markers'
import { deriveNativeChatRowContent } from '../../../../../../shared/native-chat/transcript/row-content/native-chat-row-content'
import {
  NATIVE_CHAT_USER_MESSAGE_FOLDED_PX,
  nativeChatUserMessageFolds
} from '../../../../../../shared/native-chat/transcript/folding/native-chat-user-message-fold'
import { shownRowCount } from '../../../../../../shared/list-overflow'

export type NativeChatRowContentMetrics = {
  role: NativeChatMessage['role']
  compactAgentMessage?: boolean
  /** Wrapped display lines of prose, not source lines. */
  textLines: number
  /** A user prompt long enough to mount folded behind "Show full message". */
  userFolds: boolean
  imageCount: number
  toolCount: number
  /** One closed summary row per subagent group; its rows exist only once opened. */
  subagentGroupCount: number
  backgroundTaskCount: number
}

export type NativeChatRowChromeMetrics = {
  hasReceipt: boolean
  hasStatus: boolean
  hasTurnDiff: boolean
  turnDiffFileCount?: number
  hasOpenedPullRequests?: boolean
  /** Folded prose/tools paint only a roster and must not reserve their expanded height. */
  folded?: boolean
  /** Clamped single-line Needs you cards drawn in place of the message body. */
  needsYouCount?: number
  /** What their inline answers (wrapped question, context, buttons) add to those lines. */
  needsYouAnswersPx?: number
}

export type NativeChatRowTypography = {
  lineHeightPx: number
  charsPerLine: number
  /** Spacing and controls relative to the default; bounded separately from message text. */
  spacingScale: number
}
export const DEFAULT_ROW_TYPOGRAPHY: NativeChatRowTypography = {
  lineHeightPx: 22,
  charsPerLine: 96,
  spacingScale: 1
}
const PROSE_MIN_LINES = 1
/** The bubble's padding. */
const USER_BUBBLE_CHROME_PX = 20
/** In-flow user footer: `gap-0.5` + `mt-0.5` (4px) above `h-6` (24px). */
const USER_META_ROW_PX = 28
const USER_FOLD_TOGGLE_PX = 24
const IMAGE_STRIP_PX = 88
/** Header margin and vertical padding; its summary can occupy two text lines. */
const TOOL_RUN_CHROME_PX = 16
/** A reasoning row draws only its one-line trigger (`min-h-6`) until opened; opening remeasures it. */
const COLLAPSED_REASONING_PX = 24
/** A collapsed one-line event, agent mail, handoff, or bot update fold row (`h-7` / `min-h-7`). */
export const NATIVE_CHAT_ONE_LINE_ROW_PX = 28
/** One clamped `Needs you` row (`min-h-7`, matching other timeline rows) and the `gap-1.5` between items. */
const NEEDS_YOU_ROW_PX = NATIVE_CHAT_ONE_LINE_ROW_PX
const NEEDS_YOU_GAP_PX = 6
/** The answer's left indent plus the row's label, in characters. */
const NEEDS_YOU_LABEL_CHARS = 16
const NEEDS_YOU_CONTEXT_LINES = 3
/** An option's padding and border (`py-1`), one `text-xs` line, and `gap-1.5`. */
const NEEDS_YOU_OPTION_CHROME_PX = 10
const NEEDS_YOU_OPTION_LINE_PX = 16
const SUBAGENT_ROW_PX = 32
export const NATIVE_CHAT_SUBAGENT_HEAD_PX = SUBAGENT_ROW_PX
const STATUS_ROW_PX = 28
/** A turn's "Worked for" bar (`min-h-6`). */
const TURN_BAR_PX = 24
const TURN_DIFF_PX = 28
/** Desktop rows a changed-files card shows before "Show N more"; mobile keeps the shared limit. */
export const NATIVE_CHAT_TURN_DIFF_SHOWN_FILES = 5
const RECEIPT_PX = 56
/** In-flow response action row: `mt-2` (8px) + `h-5` (20px). */
const AGENT_CONTROLS_PX = 28
const ROW_MIN_PX = 24
/** The gap between blocks (`gap-4`). Charge it inside a row only; the virtualizer owns inter-row
 *  gaps, which would otherwise compound drift. */
export const NATIVE_CHAT_ROW_GAP_PX = 16
// Cap estimates to keep scrolling usable; mounted measurements may legitimately exceed this limit.
const ROW_MAX_PX = 1600

export function estimateNativeChatTextLines(
  markdown: string,
  charsPerLine = DEFAULT_ROW_TYPOGRAPHY.charsPerLine,
  maxLines = Number.POSITIVE_INFINITY
): number {
  if (markdown.length === 0) {
    return 0
  }
  let lines = 0
  let lineStart = 0
  const length = Math.min(markdown.length, Math.ceil(maxLines * Math.max(1, charsPerLine)))
  for (let index = 0; index <= length; index += 1) {
    if (index === length || markdown.charCodeAt(index) === 10) {
      const length = index - lineStart
      lines += Math.max(PROSE_MIN_LINES, Math.ceil(length / charsPerLine))
      lineStart = index + 1
      if (lines >= maxLines) {
        return maxLines
      }
    }
  }
  return lines
}

/** What a Needs you row's inline answer draws beyond its one line. */
export function estimateNativeChatNeedsYouAnswerPx(
  ask: {
    question: string
    context: string
    replies: readonly { label: string; detail?: string }[]
  },
  typography = DEFAULT_ROW_TYPOGRAPHY
): number {
  const { lineHeightPx, spacingScale: scale } = typography
  const chars = Math.max(1, typography.charsPerLine - NEEDS_YOU_LABEL_CHARS)
  const questionLines = estimateNativeChatTextLines(ask.question, chars)
  const contextLines = estimateNativeChatTextLines(ask.context, typography.charsPerLine)
  let height = (questionLines - 1) * lineHeightPx
  if (contextLines > 0) {
    height += Math.min(contextLines, NEEDS_YOU_CONTEXT_LINES) * lineHeightPx
    // Show more.
    height += (contextLines > NEEDS_YOU_CONTEXT_LINES ? NEEDS_YOU_OPTION_LINE_PX : 0) * scale
    height += NEEDS_YOU_GAP_PX * scale
  }
  // Options wrap side by side, each as wide as its words.
  let rowChars = 0
  let rowPx = 0
  for (const { label, detail = '' } of ask.replies) {
    const width = Math.min(chars, Math.max(label.length, detail.length) + 4)
    const lines =
      estimateNativeChatTextLines(label, chars) + estimateNativeChatTextLines(detail, chars)
    const px =
      (lines * NEEDS_YOU_OPTION_LINE_PX + NEEDS_YOU_OPTION_CHROME_PX + NEEDS_YOU_GAP_PX) * scale
    if (rowChars > 0 && rowChars + width > chars) {
      height += rowPx
      rowChars = 0
      rowPx = 0
    }
    rowChars += width
    rowPx = Math.max(rowPx, px)
  }
  return height + rowPx
}

const metricsCache = new WeakMap<
  NativeChatMessage,
  {
    charsPerLine: number
    maxLines: number
    truncated: boolean
    metrics: NativeChatRowContentMetrics
  }
>()

/** Cache per message identity so streaming and line-height changes reuse wrapped line counts. */
export function nativeChatRowContentMetrics(
  message: NativeChatMessage,
  typography = DEFAULT_ROW_TYPOGRAPHY
): NativeChatRowContentMetrics {
  const maxLines = Math.ceil(ROW_MAX_PX / typography.lineHeightPx)
  const cached = metricsCache.get(message)
  if (
    cached?.charsPerLine === typography.charsPerLine &&
    (!cached.truncated || cached.maxLines === maxLines || cached.metrics.textLines >= maxLines)
  ) {
    return cached.metrics
  }
  const content = deriveNativeChatRowContent(withoutSentImagePromptMarkers(message))
  const scanLimit = Math.ceil(maxLines * Math.max(1, typography.charsPerLine))
  const charBudget = Math.max(601, scanLimit)
  const markdown = nativeChatProseToMarkdown(content.prose, charBudget)
  const textLines = estimateNativeChatTextLines(markdown, typography.charsPerLine, maxLines)
  // Surrogate-safe slicing can stop 1 code unit shy of charBudget; any limit hit means more text may follow.
  const truncated =
    textLines >= maxLines || markdown.length >= scanLimit || markdown.length >= charBudget - 1
  const metrics: NativeChatRowContentMetrics = {
    role: message.role,
    compactAgentMessage:
      agentMessageIsCompact(message) || nativeChatMessageDrawsOneLineRow(message),
    textLines,
    userFolds: message.role === 'user' && nativeChatUserMessageFolds(markdown),
    imageCount: content.prose.filter((block) => block.type === 'image-ref').length,
    toolCount: content.tools.length,
    subagentGroupCount: content.subagentGroups.length,
    backgroundTaskCount: content.backgroundTasks.length
  }
  metricsCache.set(message, {
    charsPerLine: typography.charsPerLine,
    maxLines,
    truncated,
    metrics
  })
  return metrics
}

/** Collapsed work runs show the lead text and one header; opening thoughts triggers remeasurement. */
export function nativeChatWorkRunContentMetrics(
  head: NativeChatRowContentMetrics,
  headIsLead: boolean
): NativeChatRowContentMetrics {
  return {
    role: 'assistant',
    textLines: headIsLead ? head.textLines : 0,
    userFolds: false,
    imageCount: headIsLead ? head.imageCount : 0,
    toolCount: 1,
    subagentGroupCount: 0,
    backgroundTaskCount: 0
  }
}

/** A row estimate with its response's action row under it. */
export function nativeChatRowHeightWithControls(
  estimatedHeight: number,
  typography = DEFAULT_ROW_TYPOGRAPHY
): number {
  return Math.min(ROW_MAX_PX, estimatedHeight + AGENT_CONTROLS_PX * typography.spacingScale)
}

/** Whether the row draws work (thoughts, tool runs, subagent or task rows) and no words or images. */
export function nativeChatMetricsDrawOnlyWork(metrics: NativeChatRowContentMetrics): boolean {
  return (
    metrics.role === 'reasoning' || (!nativeChatMetricsDrawProse(metrics) && drawsWork(metrics))
  )
}

/** Whether the row's last drawn part is work: an assistant row draws its tool run after its words,
 *  and the journal writes task and subagent rows as system rows. */
export function nativeChatMetricsEndOnWork(metrics: NativeChatRowContentMetrics): boolean {
  return (
    metrics.role === 'reasoning' ||
    ((metrics.role === 'assistant' || metrics.role === 'system') && drawsWork(metrics))
  )
}

export function nativeChatMetricsDrawProse(metrics: NativeChatRowContentMetrics): boolean {
  return metrics.role !== 'reasoning' && (metrics.textLines > 0 || metrics.imageCount > 0)
}

function drawsWork(metrics: NativeChatRowContentMetrics): boolean {
  return metrics.toolCount + metrics.subagentGroupCount + metrics.backgroundTaskCount > 0
}

export function estimateNativeChatRowHeight(
  content: NativeChatRowContentMetrics,
  chrome: NativeChatRowChromeMetrics,
  typography = DEFAULT_ROW_TYPOGRAPHY
): number {
  const scale = typography.spacingScale
  let partCount = 0
  let height = 0
  if (chrome.hasReceipt) {
    height = RECEIPT_PX * scale
    partCount = 1
  } else if (chrome.folded === true) {
    // A folded row still draws the subagent and task rows it keeps.
    height = (content.subagentGroupCount + content.backgroundTaskCount) * STATUS_ROW_PX * scale
    partCount = height > 0 ? 1 : 0
  } else if ((chrome.needsYouCount ?? 0) > 0) {
    const count = chrome.needsYouCount!
    height =
      (count * NEEDS_YOU_ROW_PX + (count - 1) * NEEDS_YOU_GAP_PX) * scale +
      (chrome.needsYouAnswersPx ?? 0)
    partCount = 1
  } else if (content.compactAgentMessage) {
    height = NATIVE_CHAT_ONE_LINE_ROW_PX * scale
    partCount = 1
  } else {
    height =
      content.role === 'reasoning'
        ? content.textLines > 0
          ? COLLAPSED_REASONING_PX * scale
          : 0
        : content.userFolds
          ? (NATIVE_CHAT_USER_MESSAGE_FOLDED_PX + USER_FOLD_TOGGLE_PX) * scale
          : content.textLines * typography.lineHeightPx
    if (content.role === 'user' && content.textLines > 0) {
      height += (USER_BUBBLE_CHROME_PX + USER_META_ROW_PX) * scale
    }
    if (content.imageCount > 0) {
      height += IMAGE_STRIP_PX * scale
    }
    if (content.toolCount > 0) {
      // A run is one collapsed header by default; its members only exist while open.
      height += TOOL_RUN_CHROME_PX * scale + 2 * typography.lineHeightPx
    }
    height += (content.subagentGroupCount + content.backgroundTaskCount) * STATUS_ROW_PX * scale
    partCount = height > 0 ? 1 : 0
  }
  if (chrome.hasStatus) {
    height += TURN_BAR_PX * scale
    partCount += 1
  }
  if (chrome.hasTurnDiff) {
    const files = chrome.turnDiffFileCount ?? 0
    const shownFiles = shownRowCount(files, NATIVE_CHAT_TURN_DIFF_SHOWN_FILES)
    // A one-file card has no header row.
    const headerRows = files === 1 ? 0 : 1
    height += TURN_DIFF_PX * scale * (headerRows + shownFiles + (shownFiles < files ? 1 : 0))
    partCount += 1
  }
  if (chrome.hasOpenedPullRequests) {
    // One status row, however many it lists once opened.
    height += STATUS_ROW_PX * scale
    partCount += 1
  }
  height += Math.max(0, partCount - 1) * NATIVE_CHAT_ROW_GAP_PX
  return Math.min(ROW_MAX_PX, Math.max(ROW_MIN_PX, height))
}
