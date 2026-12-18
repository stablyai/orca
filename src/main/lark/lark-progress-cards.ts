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

export type LarkCardStep = {
  title: string
  status: 'completed' | 'in_progress' | 'pending'
  failed?: true
}

export type LarkSettledStatusKind = 'done' | 'failed' | 'stopped'

export const LARK_CARD_SUMMARY_MAX_BYTES = 120
const LARK_CARD_SUMMARY_SCAN_MAX_CHARS = 2_048
export const LARK_STEP_TITLE_MAX_CHARS = 120
export const LARK_MAX_EXACT_STEP_COUNT = 2_000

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

function formatStepLine(step: LarkCardStep): string {
  const text = escapeCardMarkdown(clipCardChars(step.title, LARK_STEP_TITLE_MAX_CHARS))
  if (step.failed) {
    return `✗ ${text}`
  }
  return step.status === 'in_progress'
    ? `• **${text}**`
    : step.status === 'pending'
      ? `○ ${text}`
      : `✓ ${text}`
}

export function buildStepsPanel(input: {
  title: string
  steps: readonly LarkCardStep[]
  expanded: boolean
  thinking?: string
}): Record<string, unknown> {
  const elements: Record<string, unknown>[] = []
  const thinking = input.thinking?.trim()
  if (thinking) {
    elements.push({
      tag: 'div',
      text: { tag: 'plain_text', content: `💭 ${thinking}`, text_color: 'grey' }
    })
  }
  if (input.steps.length > 0) {
    elements.push({ tag: 'markdown', content: input.steps.map(formatStepLine).join('\n') })
  }
  return {
    tag: 'collapsible_panel',
    expanded: input.expanded,
    background_color: 'grey',
    padding: '6px 10px',
    border: { color: 'grey', corner_radius: '6px' },
    header: {
      title: { tag: 'plain_text', content: input.title },
      icon: {
        tag: 'standard_icon',
        token: 'down-small-ccm_outlined',
        color: 'grey',
        size: '14px 14px'
      },
      icon_position: 'right',
      icon_expanded_angle: -180
    },
    elements
  }
}

export function formatSettledStatusTitle(input: {
  kind: LarkSettledStatusKind
  stepsCount: number
  totalSteps?: number
  totalStepsCapped?: boolean
  tookMs?: number
}): string {
  const duration =
    input.tookMs !== undefined
      ? formatNativeChatDuration(Math.max(1, Math.round(input.tookMs / 1_000)))
      : undefined
  const count = Math.max(input.stepsCount, input.totalSteps ?? 0)
  if (count > 0) {
    const suffix = input.totalStepsCapped ? '+' : ''
    const stepsLabel = !input.totalStepsCapped && count === 1 ? '1 step' : `${count}${suffix} steps`
    if (input.kind === 'done') {
      return duration ? `Worked for ${duration} · ${stepsLabel}` : stepsLabel
    }
    const prefix = input.kind === 'failed' ? 'Failed' : 'Stopped'
    return duration ? `${prefix} after ${duration} · ${stepsLabel}` : `${prefix} · ${stepsLabel}`
  }
  if (input.kind === 'done') {
    return duration ? `Done · ${duration}` : 'Done'
  }
  const prefix = input.kind === 'failed' ? 'Failed' : 'Stopped'
  return duration ? `${prefix} after ${duration}` : prefix
}

export function fitStepsToCardLimit(
  steps: readonly LarkCardStep[],
  make: (visibleSteps: readonly LarkCardStep[]) => LarkCard2
): LarkCard2 {
  let card = make(steps)
  let keep = steps.length
  while (keep > 0 && serializedCardByteLength(card) > LARK_CARD_MAX_BYTES) {
    keep = Math.floor(keep / 2)
    card = make(keep > 0 ? steps.slice(-keep) : [])
  }
  return card
}

export function buildStatusCard(input: {
  statusText: string
  steps?: readonly LarkCardStep[]
  totalSteps?: number
  totalStepsCapped?: boolean
  canStop?: boolean
  stopValue?: Record<string, string>
}): LarkCard2 {
  const statusText = clipCardChars(input.statusText, LARK_STEP_TITLE_MAX_CHARS) || 'Working…'
  const columns: Record<string, unknown>[] = [
    {
      tag: 'column',
      width: 'weighted',
      weight: 1,
      vertical_align: 'center',
      elements: [
        {
          tag: 'div',
          icon: { tag: 'standard_icon', token: statusIconToken(statusText), color: 'blue' },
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
  const summary = formatCardSummary(statusText)
  const steps = input.steps?.filter((step) => step.title.trim().length > 0) ?? []
  const totalCount = Math.max(steps.length, input.totalSteps ?? 0)
  const panelTitle = `Steps (${totalCount}${input.totalStepsCapped ? '+' : ''})`
  const make = (visibleSteps: readonly LarkCardStep[]): LarkCard2 => {
    const elements: Record<string, unknown>[] = [statusRow]
    if (visibleSteps.length > 0) {
      elements.push(buildStepsPanel({ title: panelTitle, steps: visibleSteps, expanded: true }))
    }
    return makeCard(elements, undefined, summary, 'compact')
  }
  return fitStepsToCardLimit(steps, make)
}
