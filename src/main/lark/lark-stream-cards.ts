// The Feishu/Lark card a DM's reply streams into (JSON 2.0): the turn's thinking and steps in a
// panel, open while it runs and folded once it ends, and the answer below. Process text is
// plain_text, so nothing a command or a thought holds renders as markdown.
import { IM_SHOWN_STEPS, IM_THINKING_CHARS } from '../im-stream/im-stream-live'
import { maskImText, type ImStep } from '../im-stream/im-stream-step'
import type { ImTurnView } from '../im-stream/im-stream-turn-view'
import { clampUtf8TextPrefix } from '../../shared/text/utf8-byte-limits'
import type { LarkAnswerWorkSummary, LarkCard2, LarkCardStep } from './lark-progress-cards'

/** Answer bytes in a card or continuation: within Feishu's documented 30 KB card content, with
 *  room for the process panel and footer. */
export const LARK_ANSWER_PART_BYTES = 20 * 1024

export type LarkProcess = Pick<ImTurnView, 'thinking' | 'steps'>

const MARK: Record<ImStep['state'], string> = { running: '⏳', done: '✅', failed: '❌' }

function clipThinking(text: string): string {
  const line = text.replace(/\s+/g, ' ').trim()
  return line.length <= IM_THINKING_CHARS
    ? line
    : `…${line.slice(line.length - IM_THINKING_CHARS + 1).trimStart()}`
}

function plain(content: string, grey = false): Record<string, unknown> {
  return {
    tag: 'div',
    text: { tag: 'plain_text', content, ...(grey ? { text_color: 'grey' } : {}) }
  }
}

function footerElement(text: string): Record<string, unknown> {
  const escaped = clampUtf8TextPrefix(text, 256).replace(/[<>&]/g, (c) =>
    c === '<' ? '&lt;' : c === '>' ? '&gt;' : '&amp;'
  )
  return { tag: 'markdown', content: `<font color="grey">${escaped}</font>` }
}

function tail(text: string, max: number): string {
  const line = text.replace(/\s+/g, ' ').trim()
  return line.length <= max ? line : `…${line.slice(line.length - max + 1).trimStart()}`
}

function processPanel(process: LarkProcess | null, running: boolean): Record<string, unknown>[] {
  const thinking = process ? tail(maskImText(process.thinking), IM_THINKING_CHARS) : ''
  const steps = process?.steps ?? []
  const shown = steps.slice(-IM_SHOWN_STEPS)
  const lines = shown.map((step) => `${MARK[step.state]} ${step.summary}`)
  if (steps.length > shown.length) {
    lines.unshift(`… ${steps.length - shown.length} earlier steps`)
  }
  if (!thinking && lines.length === 0) {
    return []
  }
  const count = steps.length === 1 ? '1 step' : `${steps.length} steps`
  return [
    {
      tag: 'collapsible_panel',
      expanded: running,
      header: {
        title: {
          tag: 'plain_text',
          content: running ? `Working · ${count}` : `Process · ${count}`
        }
      },
      elements: [
        ...(thinking ? [plain(`💭 ${thinking}`, true)] : []),
        ...(lines.length > 0 ? [plain(lines.join('\n'))] : [])
      ]
    }
  ]
}

function answerElement(text: string): Record<string, unknown> {
  // A card's markdown image must name an image the bot uploaded; any other fails the whole card.
  return text.includes('![') || /<img\b/i.test(text)
    ? plain(text)
    : { tag: 'markdown', content: text }
}

function card(summary: string, elements: Record<string, unknown>[]): LarkCard2 {
  return {
    schema: '2.0',
    config: {
      wide_screen_mode: true,
      update_multi: true,
      summary: { content: tail(summary, 60) }
    },
    body: { elements }
  }
}

/** The card while its turn runs: the process open, the answer so far, cut to one card. */
export function buildLarkLiveCard(input: {
  view: ImTurnView
  botName?: string
  canStop?: boolean
  stopValue?: Record<string, string>
}): LarkCard2 {
  const { view } = input
  const answer = view.answer.trim()
  const shown =
    Buffer.byteLength(answer) <= LARK_ANSWER_PART_BYTES
      ? answer
      : `${clampUtf8TextPrefix(answer, LARK_ANSWER_PART_BYTES - 64)}\n\n…`
  const step = view.steps.findLast((each) => each.state === 'running')
  const elements: Record<string, unknown>[] = [
    ...processPanel(view, true),
    shown ? answerElement(shown) : plain('Working on it in Orca…', true)
  ]
  if (input.canStop && input.stopValue) {
    elements.push({
      tag: 'button',
      type: 'default',
      text: { tag: 'plain_text', content: 'Stop' },
      behaviors: [{ type: 'callback', value: input.stopValue }]
    })
  }
  if (input.botName) {
    elements.push(footerElement(input.botName))
  }
  return card(step ? `Working · ${step.summary}` : 'Working in Orca…', elements)
}

function processStep(step: ImStep): LarkCardStep {
  return {
    title: step.summary,
    status: step.state === 'running' ? 'in_progress' : 'completed',
    ...(step.state === 'failed' ? { failed: true as const } : {})
  }
}

/** Adds the journal turn's thinking and tool steps to the activity/plan work summary main already
 *  keeps for the final card. */
export function mergeLarkProcessWorkSummary(
  workSummary: LarkAnswerWorkSummary | undefined,
  process: LarkProcess | null | undefined
): LarkAnswerWorkSummary | undefined {
  if (!process) {
    return workSummary
  }
  const thinking = process.thinking.trim() ? clipThinking(maskImText(process.thinking)) : ''
  const steps = process.steps.map(processStep)
  if (!workSummary && !thinking && steps.length === 0) {
    return undefined
  }
  const base: LarkAnswerWorkSummary = workSummary ?? { steps: [] }
  const { totalSteps: _total, totalStepsCapped: _capped, ...rest } = base
  if (steps.length > 0) {
    return {
      ...rest,
      steps,
      ...(thinking ? { thinking } : {})
    }
  }
  return {
    ...base,
    ...(thinking ? { thinking } : {})
  }
}

/** The card of a follow-up whose message joined another message's turn. */
export function buildLarkJoinedCard(headExcerpt?: string): LarkCard2 {
  const into = headExcerpt ? `“${headExcerpt}”` : 'your earlier message'
  return card('Answered together in Orca', [
    plain(`Orca read this together with ${into} and answers both in the reply to it.`, true)
  ])
}
