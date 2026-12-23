// Card JSON 2.0 templates for interactive prompts, notes, and final answers.
import { larkCardMarkdown } from './lark-answer-markdown'
import { sanitizeLarkCardMarkdown } from './lark-card-markdown'
import {
  LARK_CARD_MAX_BYTES,
  escapeCardHtml,
  formatCardSummary,
  formatSettledStatusTitle,
  makeCard,
  markdownSummaryPreview,
  serializedCardByteLength,
  truncateUtf8,
  type LarkCard2,
  type LarkSettledStatusKind
} from './lark-progress-cards'

export {
  LARK_CARD_MAX_BYTES,
  LARK_WORKING_STATUS_TEXT,
  buildStatusCard,
  serializedCardByteLength,
  type LarkCard2,
  type LarkCardStep,
  type LarkSettledStatusKind
} from './lark-progress-cards'

export type LarkCardButtonOption = {
  id: string
  label: string
  style?: 'primary' | 'default' | 'danger'
}

export type LarkAnswerDelivery =
  | { mode: 'card'; card: LarkCard2 }
  | { mode: 'file_upload'; summaryCard: LarkCard2; fileName: string; fileBytes: Buffer }

function footerElement(text: string): Record<string, unknown> {
  return { tag: 'markdown', content: `<font color="grey">${escapeCardHtml(text)}</font>` }
}

/** Compact Card JSON 2.0 grey subtext note (Lark has no unboxed context line). */
export function buildNoteCard(text: string): LarkCard2 {
  return makeCard([footerElement(text)], undefined, text)
}

/**
 * What an agent or a tool wrote, as plain words: a tag in it would notify people, and an image or an
 * unknown id makes Lark refuse the whole card. An invisible joiner, since an escape shows inside code.
 */
export const larkPlainWords = (text: string): string =>
  text.replace(/<(?=[/a-z])/gi, '<\u2060').replace(/!(?=\[)/g, '!\u2060')

const LARK_CARD_TITLE_MAX_BYTES = 256
// A tag the size limit cut short: Lark refuses a card holding half an id.
const CUT_TAG = /<at id=\w+>(?:<\/?\w*)?\u2026$|<(?:a|at(?: \w*(?:=\w*)?)?)?\u2026$/
const LARK_CARD_FOOTER_MAX_BYTES = 256
const LARK_CARD_OPTION_MAX_BYTES = 128

const SETTLED_STATUS_ICONS: Record<LarkSettledStatusKind, { token: string; color: string }> = {
  done: { token: 'yes_outlined', color: 'green' },
  failed: { token: 'warning_outlined', color: 'red' },
  stopped: { token: 'stop_outlined', color: 'grey' }
}

/** Compact 1-line settled status card replacing the live Working/Stop card at turn end. */
export function buildSettledStatusCard(input: {
  kind: LarkSettledStatusKind
  tookMs?: number
  footerText?: string
}): LarkCard2 {
  const title = formatSettledStatusTitle(input)
  const icon = SETTLED_STATUS_ICONS[input.kind]
  const footerText = input.footerText
    ? truncateUtf8(input.footerText, LARK_CARD_FOOTER_MAX_BYTES)
    : undefined
  return makeCard(
    [
      {
        tag: 'div',
        icon: { tag: 'standard_icon', token: icon.token, color: icon.color },
        text: { tag: 'plain_text', content: title, lines: 1 }
      },
      ...(footerText ? [footerElement(footerText)] : [])
    ],
    undefined,
    formatCardSummary(title),
    'compact'
  )
}

function fitCardBodyToLimit(
  text: string,
  make: (bodyText: string) => LarkCard2,
  emptyFallback: string = ''
): LarkCard2 {
  let card = make(text)
  if (serializedCardByteLength(card) <= LARK_CARD_MAX_BYTES) {
    return card
  }
  let budget = Math.max(256, LARK_CARD_MAX_BYTES - 2048)
  card = make(truncateUtf8(text, budget))
  while (serializedCardByteLength(card) > LARK_CARD_MAX_BYTES && budget > 128) {
    budget = Math.floor(budget * 0.75)
    card = make(truncateUtf8(text, budget))
  }
  return serializedCardByteLength(card) <= LARK_CARD_MAX_BYTES ? card : make(emptyFallback)
}

export function buildPromptCard(input: {
  promptId: string
  kind: 'approval' | 'question'
  title: string
  body: string
  options: readonly LarkCardButtonOption[]
  footerText?: string
}): LarkCard2 {
  const title = truncateUtf8(input.title, LARK_CARD_TITLE_MAX_BYTES)
  const footerText = input.footerText
    ? truncateUtf8(input.footerText, LARK_CARD_FOOTER_MAX_BYTES)
    : undefined
  const rawClippedLabels = input.options.map((option) =>
    truncateUtf8(option.label, LARK_CARD_OPTION_MAX_BYTES)
  )
  const hasClippedCollision =
    new Set(rawClippedLabels).size < rawClippedLabels.length &&
    rawClippedLabels.some((label, index) => label !== input.options[index]!.label)
  const buttonLabels = hasClippedCollision
    ? input.options.map((option, index) =>
        truncateUtf8(`${index + 1}. ${option.label}`, LARK_CARD_OPTION_MAX_BYTES)
      )
    : rawClippedLabels
  const written = hasClippedCollision
    ? [
        input.body.trim(),
        input.options
          .map((option, index) => `${index + 1}. ${escapeCardHtml(option.label)}`)
          .join('\n')
      ]
        .filter(Boolean)
        .join('\n\n')
    : input.body
  const fullBody = larkPlainWords(sanitizeLarkCardMarkdown(written))

  const make = (bodyText: string): LarkCard2 => {
    const elements: Record<string, unknown>[] = bodyText.trim()
      ? [{ tag: 'markdown', content: bodyText }]
      : []
    input.options.forEach((option, index) => {
      elements.push({
        tag: 'button',
        type: option.style ?? 'default',
        text: { tag: 'plain_text', content: buttonLabels[index]! },
        behaviors: [
          {
            type: 'callback',
            value: { action: 'answer', promptId: input.promptId, optionId: option.id }
          }
        ]
      })
    })
    if (footerText) {
      elements.push(footerElement(footerText))
    }
    return makeCard(elements, {
      title: { tag: 'plain_text', content: title },
      template: input.kind === 'approval' ? 'orange' : 'blue'
    })
  }
  return fitCardBodyToLimit(fullBody, make)
}

export function buildResolvedPromptCard(input: {
  title: string
  resolutionText: string
  footerText?: string
}): LarkCard2 {
  const title = truncateUtf8(input.title, LARK_CARD_TITLE_MAX_BYTES)
  const footerText = input.footerText
    ? truncateUtf8(input.footerText, LARK_CARD_FOOTER_MAX_BYTES)
    : undefined
  const make = (resolutionText: string): LarkCard2 =>
    makeCard(
      [
        { tag: 'markdown', content: resolutionText },
        ...(footerText ? [footerElement(footerText)] : [])
      ],
      {
        title: { tag: 'plain_text', content: title },
        template: 'grey'
      }
    )
  return fitCardBodyToLimit(sanitizeLarkCardMarkdown(input.resolutionText), make, 'Answered.')
}

/** `plain`: the same words without card tags, for the chat list; `file`: those for an attached file. */
type LarkAnswerInput = {
  markdown: string
  message?: string
  plain?: string
  file?: string
  footerText?: string
}

function sanitizeAnswer(input: LarkAnswerInput): LarkAnswerInput {
  const markdown = sanitizeLarkCardMarkdown(input.markdown)
  const message =
    input.message === undefined || input.message === input.markdown
      ? markdown
      : sanitizeLarkCardMarkdown(input.message)
  const plain =
    input.plain === undefined || input.plain === input.markdown
      ? markdown
      : sanitizeLarkCardMarkdown(input.plain)
  return { ...input, markdown, ...(input.message === undefined ? {} : { message }), plain }
}

export async function buildAnswerCard(input: LarkAnswerInput): Promise<LarkCard2> {
  return makeAnswerCard(sanitizeAnswer(input))
}

async function makeAnswerCard(input: LarkAnswerInput): Promise<LarkCard2> {
  const content = await larkCardMarkdown(input.markdown, input.message)
  const elements: Record<string, unknown>[] = [{ tag: 'markdown', content }]
  if (input.footerText) {
    elements.push(footerElement(input.footerText))
  }
  const summary = markdownSummaryPreview(input.plain ?? input.markdown, input.footerText)
  return makeCard(elements, undefined, summary)
}

/** Returns a single Card JSON 2.0 when <=24 KB, else a preview card plus a `reply.md` upload. */
export async function prepareAnswerDelivery(raw: LarkAnswerInput): Promise<LarkAnswerDelivery> {
  const input = sanitizeAnswer(raw)
  const fullCard = await makeAnswerCard(input)
  if (serializedCardByteLength(fullCard) <= LARK_CARD_MAX_BYTES) {
    return { mode: 'card', card: fullCard }
  }
  const plain = input.plain ?? input.markdown
  const notice = '\n\n*(Full response attached as `reply.md`.)*'
  let budget = Math.max(1024, LARK_CARD_MAX_BYTES - 2048)
  const clipped = () => truncateUtf8(input.markdown, budget).replace(CUT_TAG, '…') + notice
  let summaryCard = await makeAnswerCard({ ...input, markdown: clipped() })
  while (serializedCardByteLength(summaryCard) > LARK_CARD_MAX_BYTES && budget > 256) {
    budget = Math.floor(budget * 0.75)
    summaryCard = await makeAnswerCard({ ...input, markdown: clipped() })
  }
  if (serializedCardByteLength(summaryCard) > LARK_CARD_MAX_BYTES) {
    summaryCard = await makeAnswerCard({ markdown: clipped(), plain })
  }
  return {
    mode: 'file_upload',
    summaryCard,
    fileName: 'reply.md',
    fileBytes: Buffer.from(input.file ?? plain, 'utf-8')
  }
}
