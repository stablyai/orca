import { NATIVE_CHAT_IMAGE_OPERATION_PRESENTATION } from '#shared/native-chat/transcript/images/native-chat-generated-image'
import { nativeChatProseToMarkdown } from '#shared/native-chat/transcript/row-content/native-chat-prose'
// Keep estimates arithmetic over cached metrics; per-measurement block scans would traverse the whole transcript.

import { agentMessageIsCompact } from '#shared/agent-session/view/messages/agent-message-presentation'
import { nativeChatMessageDrawsOneLineRow } from '#shared/native-chat/transcript/events/native-chat-activity-rows'
import type { NativeChatMessage } from '#shared/native-chat/native-chat-types'
import { withoutSentImagePromptMarkers } from '#shared/native-chat/transcript/images/native-chat-sent-image-prompt-markers'
import { isNativeChatNarration } from '#shared/native-chat/transcript/row-content/native-chat-narration'
import { deriveNativeChatRowContent } from '#shared/native-chat/transcript/row-content/native-chat-row-content'
import {
  NATIVE_CHAT_USER_MESSAGE_FOLDED_PX,
  nativeChatUserMessageFolds
} from '#shared/native-chat/transcript/folding/native-chat-user-message-fold'
import { shownRowCount } from '#shared/list-overflow'

type NativeChatRowContentMetrics = {
  role: NativeChatMessage['role']
  compactAgentMessage?: boolean
  /** Wrapped display lines of prose, not source lines. */
  textLines: number
  /** A user prompt long enough to mount folded behind "Show full message". */
  userFolds: boolean
  imageCount: number
  viewedImages?: boolean
  toolCount: number
  /** One closed summary row per subagent group; its rows exist only once opened. */
  subagentGroupCount: number
  backgroundTaskCount: number
}

type NativeChatRowChromeMetrics = {
  hasReceipt: boolean
  hasStatus: boolean
  hasTurnDiff: boolean
  turnDiffFileCount?: number
  hasOpenedPullRequests?: boolean
  /** Folded prose/tools paint only a roster and must not reserve their expanded height. */
  folded?: boolean
  /** Clamped single-line Needs you cards drawn in place of the message body. */
  needsYouCount?: number
  webhookSetupCard?: boolean
  /** A working turn's reply is never shorter than the Thinking line it took the place of. */
  standsForLiveLine?: boolean
}

/** How many pictures share a row, by where they are drawn. */
type NativeChatImagesPerRow = { viewed: number; thumbnail: number; sent: number }

export type NativeChatRowTypography = {
  lineHeightPx: number
  charsPerLine: number
  imagesPerRow: NativeChatImagesPerRow
  /** Spacing and controls relative to the default; bounded separately from message text. */
  spacingScale: number
}
/** `size-20` thumbnails, `gap-1.5` apart, over the strip's `mb-2`. */
const THUMBNAIL_STRIP = { basis: 80, row: 80, gap: 6, end: 8 }
/** Viewed images: `basis-40`, `h-40` with `mb-5` for the caption, `gap-3` apart. The estimated line of
 *  operation text already covers one caption. */
const VIEWED_IMAGE_STRIP = { basis: 160, row: 180, gap: 12, end: 8 - 20 }

/** From the transcript column's exact width: a rounded one is off by a row near each wrap. */
export function nativeChatImagesPerRow(
  columnWidthPx: number,
  spacingScale: number
): NativeChatImagesPerRow {
  // The column's own `px-[5px]`.
  const width = columnWidthPx - 10
  const fit = (widthPx: number, { basis, gap }: typeof THUMBNAIL_STRIP): number =>
    Math.max(1, Math.floor((widthPx / spacingScale + gap) / (basis + gap)))
  return {
    viewed: fit(width, VIEWED_IMAGE_STRIP),
    thumbnail: fit(width, THUMBNAIL_STRIP),
    // The person's bubble: `max-w-[80%]`, a 1px border and `px-3.5`.
    sent: fit(width * 0.8 - 2 - 28 * spacingScale, THUMBNAIL_STRIP)
  }
}

export const DEFAULT_ROW_TYPOGRAPHY: NativeChatRowTypography = {
  lineHeightPx: 22,
  charsPerLine: 96,
  imagesPerRow: nativeChatImagesPerRow(736, 1),
  spacingScale: 1
}
const PROSE_MIN_LINES = 1
/** The bubble's padding. */
const USER_BUBBLE_CHROME_PX = 20
/** In-flow user footer: `gap-0.5` + `mt-0.5` (4px) above `h-6` (24px). */
const USER_META_ROW_PX = 28
const USER_FOLD_TOGGLE_PX = 24
/** Header margin and vertical padding; its summary can occupy two text lines. */
const TOOL_RUN_CHROME_PX = 16
/** A reasoning row draws only its one-line trigger (`min-h-6`) until opened; opening remeasures it. */
const COLLAPSED_REASONING_PX = 24
/** A collapsed one-line event, agent mail, handoff, or bot update fold row (`h-7` / `min-h-7`). */
export const NATIVE_CHAT_ONE_LINE_ROW_PX = 28
/** One clamped `Needs you` row (`min-h-7`, matching other timeline rows) and the `gap-1.5` between items. */
const NEEDS_YOU_ROW_PX = NATIVE_CHAT_ONE_LINE_ROW_PX
const NEEDS_YOU_GAP_PX = 6
/** Closed setup card with a one-line name, hint and Copy URL. */
const WEBHOOK_SETUP_CARD_PX = 114
const SUBAGENT_ROW_PX = 32
export const NATIVE_CHAT_SUBAGENT_HEAD_PX = SUBAGENT_ROW_PX
const STATUS_ROW_PX = 28
/** A turn's "Worked for" bar (`min-h-6`). */
const TURN_BAR_PX = 24
const TURN_DIFF_PX = 30
/** The changed-files card's border and padding, and what its header adds beyond one row. */
const TURN_DIFF_CHROME_PX = 8
const TURN_DIFF_HEADER_EXTRA_PX = 10
/** Desktop rows a changed-files card shows before "Show N more"; mobile keeps the shared limit. */
export const NATIVE_CHAT_TURN_DIFF_SHOWN_FILES = 5
const RECEIPT_PX = 56
/** In-flow response action row: `mt-3.5` (14px) + `h-5` (20px). */
const AGENT_CONTROLS_PX = 34
const ROW_MIN_PX = 24
/** The gap between blocks (`gap-4`). Charge it inside a row only; the virtualizer owns inter-row
 *  gaps, which would otherwise compound drift. */
export const NATIVE_CHAT_ROW_GAP_PX = 16
// Cap estimates to keep scrolling usable; mounted measurements may legitimately exceed this limit.
const ROW_MAX_PX = 1600

function estimateNativeChatTextLines(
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
    role: isNativeChatNarration(message) ? 'assistant' : message.role,
    compactAgentMessage:
      agentMessageIsCompact(message) || nativeChatMessageDrawsOneLineRow(message),
    textLines,
    userFolds: message.role === 'user' && nativeChatUserMessageFolds(markdown),
    viewedImages:
      content.prose[0]?.type === 'text' &&
      content.prose[0].presentation === NATIVE_CHAT_IMAGE_OPERATION_PRESENTATION,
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
    viewedImages: head.viewedImages,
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

/** A picture strip's rows, once `perRow` of them share one. */
function imageStripHeight(
  imageCount: number,
  perRow: number,
  { row, gap, end }: typeof THUMBNAIL_STRIP
): number {
  const rows = Math.ceil(imageCount / perRow)
  return rows * row + (rows - 1) * gap + end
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
    height = (count * NEEDS_YOU_ROW_PX + (count - 1) * NEEDS_YOU_GAP_PX) * scale
    partCount = 1
  } else if (chrome.webhookSetupCard) {
    height = WEBHOOK_SETUP_CARD_PX * scale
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
      const { viewed, thumbnail, sent } = typography.imagesPerRow
      height +=
        (content.viewedImages
          ? imageStripHeight(content.imageCount, viewed, VIEWED_IMAGE_STRIP)
          : imageStripHeight(
              content.imageCount,
              content.role === 'user' ? sent : thumbnail,
              THUMBNAIL_STRIP
            )) * scale
    }
    if (content.toolCount > 0) {
      // A run is one collapsed header by default; its members only exist while open.
      height += TOOL_RUN_CHROME_PX * scale + 2 * typography.lineHeightPx
    }
    height += (content.subagentGroupCount + content.backgroundTaskCount) * STATUS_ROW_PX * scale
    if (chrome.standsForLiveLine && height > 0) {
      height = Math.max(height, ROW_MIN_PX * scale, typography.lineHeightPx + 4 * scale)
    }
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
    const rows = headerRows + shownFiles + (shownFiles < files ? 1 : 0)
    height +=
      (TURN_DIFF_CHROME_PX + headerRows * TURN_DIFF_HEADER_EXTRA_PX + TURN_DIFF_PX * rows) * scale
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
