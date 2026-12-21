// Card JSON 2.0 progress/steps builders and chat-list summary previews.
import { formatNativeChatDuration } from '../../shared/native-chat/transcript/turns/native-chat-duration'
import { sliceAtCodeUnitLimit } from '../../shared/text/surrogate-safe-text-slice'

/** Safe margin below Feishu/Lark's 30 KB interactive card limit. */
export const LARK_CARD_MAX_BYTES = 24 * 1024

export type LarkCard2 = {
  schema: '2.0'
  config: {
    wide_screen_mode: true
    update_multi: true
    width_mode?: 'compact'
    summary?: { content: string }
  }
  header?: {
    title: { tag: 'plain_text'; content: string }
    template?: 'blue' | 'wathet' | 'turquoise' | 'green' | 'yellow' | 'orange' | 'red' | 'grey'
  }
  body: { elements: Record<string, unknown>[] }
}

export type LarkCardStep = { title: string; status: 'completed' | 'in_progress' | 'pending' }

export type LarkSettledStatusKind = 'done' | 'failed' | 'stopped'

export const LARK_CARD_SUMMARY_MAX_BYTES = 120
const LARK_CARD_SUMMARY_SCAN_MAX_CHARS = 2_048
export const LARK_STEP_TITLE_MAX_CHARS = 120
export const LARK_WORKING_STATUS_TEXT = 'Working…'
const MAX_SHOWN_PLAN_STEPS = 8

export const collapseCardLine = (text: string): string => text.replace(/\s+/g, ' ').trim()

export function clipCardChars(text: string, maxChars: number): string {
  const line = collapseCardLine(text)
  return line.length <= maxChars ? line : `${sliceAtCodeUnitLimit(line, maxChars - 1).trimEnd()}…`
}

export function escapeCardHtml(text: string): string {
  return text.replace(/[<>&]/g, (c) => (c === '<' ? '&lt;' : c === '>' ? '&gt;' : '&amp;'))
}

function escapeCardMarkdown(text: string): string {
  return text.replace(/[\\*_~`[\]()<>&]/g, (ch) => {
    if (ch === '<') {
      return '&lt;'
    }
    if (ch === '>') {
      return '&gt;'
    }
    if (ch === '&') {
      return '&amp;'
    }
    return `\\${ch}`
  })
}

export function truncateUtf8(text: string, maxBytes: number): string {
  const buf = Buffer.from(text, 'utf-8')
  if (buf.length <= maxBytes) {
    return text
  }
  let end = maxBytes
  while (end > 0 && (buf[end]! & 0xc0) === 0x80) {
    end -= 1
  }
  return `${buf.subarray(0, end).toString('utf-8').trimEnd()}…`
}

export function serializedCardByteLength(card: LarkCard2): number {
  return Buffer.byteLength(JSON.stringify(card), 'utf-8')
}

export function makeCard(
  elements: Record<string, unknown>[],
  header?: LarkCard2['header'],
  summary?: string,
  widthMode?: 'compact'
): LarkCard2 {
  return {
    schema: '2.0',
    config: {
      wide_screen_mode: true,
      update_multi: true,
      ...(widthMode ? { width_mode: widthMode } : {}),
      ...(summary ? { summary: { content: summary } } : {})
    },
    ...(header ? { header } : {}),
    body: { elements }
  }
}

export function formatCardSummary(text: string): string {
  const line = collapseCardLine(text)
  return line ? truncateUtf8(line, LARK_CARD_SUMMARY_MAX_BYTES) : ''
}

function isTableSeparatorLine(line: string): boolean {
  if (!line.includes('|') || !line.includes('--')) {
    return false
  }
  const trimmed = line.trim().replace(/^\|/, '').replace(/\|$/, '')
  const cells = trimmed.split('|')
  return cells.length > 0 && cells.every((cell) => /^:?-{2,}:?$/.test(cell.trim()))
}

/** Linear-time single-line Markdown link/image stripper (`[label](url)` / `![alt](url)` -> `label`). */
function stripLineLinks(line: string): string {
  if (!line.includes('](') || !line.includes(')')) {
    return line
  }
  let out = ''
  let cursor = 0
  while (cursor < line.length) {
    const mid = line.indexOf('](', cursor)
    if (mid === -1) {
      out += line.slice(cursor)
      break
    }
    const close = line.indexOf(')', mid + 2)
    if (close === -1) {
      out += line.slice(cursor)
      break
    }
    let open = mid - 1
    while (open >= cursor && line[open] !== '[') {
      open -= 1
    }
    if (open < cursor) {
      out += line.slice(cursor, mid + 2)
      cursor = mid + 2
      continue
    }
    const start = open > cursor && line[open - 1] === '!' ? open - 1 : open
    out += line.slice(cursor, start) + line.slice(open + 1, mid)
    cursor = close + 1
  }
  return out
}

export function markdownSummaryPreview(markdown: string, fallback?: string): string | undefined {
  // Process only a bounded prefix line-by-line with horizontal whitespace only so worst-case 32 KB inputs stay O(1).
  const prefix = sliceAtCodeUnitLimit(markdown, LARK_CARD_SUMMARY_SCAN_MAX_CHARS)
  const parts: string[] = []
  for (const rawLine of prefix.split('\n')) {
    if (/^[ \t]*```/.test(rawLine) || isTableSeparatorLine(rawLine)) {
      continue
    }
    const cleaned = stripLineLinks(rawLine)
      .replace(/^[ \t]{0,3}(?:#{1,6}[ \t]+|>[ \t]*|[-*+][ \t]+|\d+\.[ \t]+)/, '')
      .replace(/\*\*|__|~~|`/g, '')
      .replace(/\|/g, ' ')
    const line = collapseCardLine(cleaned)
    if (line) {
      parts.push(line)
    }
  }
  return (
    formatCardSummary(parts.join(' ')) ||
    (fallback ? formatCardSummary(fallback) : undefined) ||
    undefined
  )
}

const statusIconToken = (statusText: string): string =>
  statusText.startsWith('Running')
    ? 'code_outlined'
    : statusText.startsWith('Updating the plan')
      ? 'list-check_outlined'
      : 'time_outlined'

const mutedPlanLine = (text: string): string => `<font color="grey">${text}</font>`

/** Explicit plan steps as inline notation markdown, windowed around the active step (matching Slack). */
export function formatPlanStepsMarkdown(steps: readonly LarkCardStep[]): string {
  const clean = steps.filter((step) => step.title.trim().length > 0)
  if (clean.length === 0) {
    return ''
  }
  const current = clean.findIndex((step) => step.status !== 'completed')
  const from = Math.max(
    0,
    Math.min((current === -1 ? clean.length : current) - 1, clean.length - MAX_SHOWN_PLAN_STEPS)
  )
  const shown = clean.slice(from, from + MAX_SHOWN_PLAN_STEPS)
  const after = clean.length - from - shown.length
  return [
    ...(from > 0 ? [mutedPlanLine(`✓ ${from} earlier ${from === 1 ? 'step' : 'steps'}`)] : []),
    ...shown.map((step) => {
      const text = escapeCardMarkdown(clipCardChars(step.title, LARK_STEP_TITLE_MAX_CHARS))
      return step.status === 'in_progress'
        ? `▸ **${text}**`
        : mutedPlanLine(`${step.status === 'completed' ? '✓' : '○'} ${text}`)
    }),
    ...(after > 0 ? [mutedPlanLine(`○ ${after} more`)] : [])
  ].join('\n')
}

export function formatSettledStatusTitle(input: {
  kind: LarkSettledStatusKind
  tookMs?: number
}): string {
  const label = input.kind === 'done' ? 'Done' : input.kind === 'failed' ? 'Failed' : 'Stopped'
  return input.tookMs !== undefined
    ? `${label} · ${formatNativeChatDuration(Math.max(1, Math.round(input.tookMs / 1_000)))}`
    : label
}

export function buildStatusCard(input: {
  loadingImage?: string
  statusText: string
  steps?: readonly LarkCardStep[]
  canStop?: boolean
  stopValue?: Record<string, string>
}): LarkCard2 {
  const statusText =
    clipCardChars(input.statusText, LARK_STEP_TITLE_MAX_CHARS) || LARK_WORKING_STATUS_TEXT
  const columns: Record<string, unknown>[] = [
    {
      tag: 'column',
      width: 'weighted',
      weight: 1,
      vertical_align: 'center',
      elements: [
        {
          tag: 'div',
          icon: input.loadingImage
            ? { tag: 'custom_icon', img_key: input.loadingImage, size: '16px 16px' }
            : { tag: 'standard_icon', token: statusIconToken(statusText), color: 'blue' },
          text: { tag: 'plain_text', content: statusText, lines: 1 }
        }
      ]
    }
  ]
  if (input.canStop && input.stopValue) {
    columns.push({
      tag: 'column',
      width: 'auto',
      vertical_align: 'center',
      elements: [
        {
          tag: 'button',
          type: 'default',
          size: 'tiny',
          icon: { tag: 'standard_icon', token: 'stop_outlined', color: 'grey' },
          text: { tag: 'plain_text', content: 'Stop' },
          behaviors: [{ type: 'callback', value: input.stopValue }]
        }
      ]
    })
  }
  const statusRow: Record<string, unknown> = {
    tag: 'column_set',
    flex_mode: 'none',
    horizontal_spacing: '8px',
    columns
  }
  const elements: Record<string, unknown>[] = [statusRow]
  const planMarkdown = input.steps?.length ? formatPlanStepsMarkdown(input.steps) : ''
  if (planMarkdown) {
    elements.push({ tag: 'markdown', text_size: 'notation', content: planMarkdown })
  }
  return makeCard(elements, undefined, formatCardSummary(statusText), 'compact')
}
