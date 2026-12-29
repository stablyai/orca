// Card JSON 2.0 templates for interactive prompts, notes, and final answers.
import { isShortPlainText, larkCardMarkdown } from './lark-answer-markdown'
import type { PendingPromptOption } from '../../shared/agent-status/contracts/agent-pending-prompt'
import { cutPromptText, PROMPT_CUT_LINE } from '../external-conversations/cut-prompt-text'
import {
  fillLarkWords,
  larkCardText,
  larkOptionText,
  larkTurnTime,
  mapLarkCardText,
  type LarkCardText
} from './lark-card-words'
import {
  LARK_CARD_MAX_BYTES,
  escapeCardHtml,
  formatSettledStatusTitle,
  makeCard,
  markdownSummaryPreview,
  serializedCardByteLength,
  truncateUtf8,
  type LarkCard2,
  type LarkSettledStatusKind
} from './lark-progress-cards'

export { buildStatusCard, type LarkCard2 } from './lark-progress-cards'

export type LarkCardButtonOption = {
  id: string
  label: string
  own?: PendingPromptOption['own']
  style?: 'primary' | 'default' | 'danger'
}

/** `text`: the same words for a text message, tried before the card. */
export type LarkWords = { card: LarkCard2; text?: string }

export type LarkAnswerDelivery =
  | ({ mode: 'card' } & LarkWords)
  | { mode: 'file_upload'; summaryCard: LarkCard2; fileName: string; fileBytes: Buffer }

const greyText = (text: string): string => `<font color="grey">${escapeCardHtml(text)}</font>`

/** Compact Card JSON 2.0 grey subtext note (Lark has no unboxed context line). */
export function buildNoteCard(text: string | LarkCardText): LarkCard2 {
  return makeCard([{ tag: 'markdown', ...mapLarkCardText(text, greyText) }], undefined, text)
}

/**
 * What an agent or a tool wrote, as plain words: a tag in it would notify people, and an image or an
 * unknown id makes Lark refuse the whole card. An invisible joiner, since an escape shows inside code.
 */
export const larkPlainWords = (text: string): string =>
  text.replace(/<(?=[/a-z])/gi, '<\u2060').replace(/!(?=\[)/g, '!\u2060')

export const LARK_CARD_TITLE_MAX_BYTES = 256
// A tag the size limit cut short: Lark refuses a card holding half an id.
const CUT_TAG = /<at id=\w+>(?:<\/?\w*)?\u2026$|<(?:a|at(?: \w*(?:=\w*)?)?)?\u2026$/
const LARK_CARD_OPTION_MAX_BYTES = 128
/** Below Feishu/Lark's 30 KB per request, with room for the other fields. */
const LARK_ESCAPED_CARD_MAX_BYTES = 29 * 1024

const SETTLED_STATUS_ICONS: Record<LarkSettledStatusKind, { token: string; color: string }> = {
  done: { token: 'yes_outlined', color: 'green' },
  failed: { token: 'warning_outlined', color: 'red' },
  stopped: { token: 'stop_outlined', color: 'grey' }
}

/** Compact 1-line settled status card replacing the live Working/Stop card at turn end. */
export function buildSettledStatusCard(input: {
  kind: LarkSettledStatusKind
  tookMs?: number
}): LarkCard2 {
  const title = formatSettledStatusTitle(input)
  const icon = SETTLED_STATUS_ICONS[input.kind]
  return makeCard(
    [
      {
        tag: 'div',
        icon: { tag: 'standard_icon', token: icon.token, color: icon.color },
        text: { tag: 'plain_text', ...title, lines: 1 }
      }
    ],
    undefined,
    title,
    'compact'
  )
}

/** The card with its English words only. */
function withoutTranslations(card: LarkCard2): LarkCard2 {
  const plain: LarkCard2 = JSON.parse(
    JSON.stringify(card, (key, value) => (key === 'i18n_content' ? undefined : value))
  )
  return plain
}

const escapedByteLength = (value: unknown): number =>
  Buffer.byteLength(JSON.stringify(JSON.stringify(value)))

/** Whole and small enough to send, also once its quotes are escaped inside the request. */
export const cardFits = (card: LarkCard2): boolean =>
  serializedCardByteLength(card) <= LARK_CARD_MAX_BYTES &&
  escapedByteLength(card) <= LARK_ESCAPED_CARD_MAX_BYTES

/** Translations only on a card that fits with nothing cut; any other is in English, its body cut. */
function fitCardBodyToLimit(text: string, make: (bodyText: string) => LarkCard2): LarkCard2 {
  const translated = make(text)
  if (cardFits(translated)) {
    return translated
  }
  const makeEnglish = (bodyText: string) => withoutTranslations(make(bodyText))
  let card = makeEnglish(text)
  if (cardFits(card)) {
    return card
  }
  let budget = Math.max(256, LARK_CARD_MAX_BYTES - 2048)
  card = makeEnglish(cutPromptText(text, budget))
  while (!cardFits(card) && budget > 128) {
    budget = Math.floor(budget * 0.75)
    card = makeEnglish(cutPromptText(text, budget))
  }
  return cardFits(card) ? card : makeEnglish('')
}

const clipTitle = (title: string | LarkCardText): LarkCardText =>
  mapLarkCardText(title, (line) => truncateUtf8(line, LARK_CARD_TITLE_MAX_BYTES))

export function buildPromptCard(input: {
  promptId: string
  externalId?: string
  kind: 'approval' | 'question'
  title: string | LarkCardText
  body: string
  /** Orca's own line under the body. */
  note?: LarkCardText
  options: readonly LarkCardButtonOption[]
}): LarkCard2 {
  const title = clipTitle(input.title)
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
  // The line of a body already cut stays the last one.
  const cutLine = input.body.endsWith(PROMPT_CUT_LINE) ? PROMPT_CUT_LINE : ''
  const written = hasClippedCollision
    ? [
        input.body.slice(0, input.body.length - cutLine.length).trim(),
        input.options
          .map((option, index) => `${index + 1}. ${escapeCardHtml(option.label)}`)
          .join('\n')
      ]
        .filter(Boolean)
        .join('\n\n') + cutLine
    : input.body
  const fullBody = larkPlainWords(written)

  const make = (bodyText: string): LarkCard2 => {
    const elements: Record<string, unknown>[] = bodyText.trim()
      ? [{ tag: 'markdown', content: bodyText }]
      : []
    if (input.note) {
      elements.push({ tag: 'markdown', ...input.note })
    }
    input.options.forEach((option, index) => {
      elements.push({
        tag: 'button',
        type: option.style ?? 'default',
        text: {
          tag: 'plain_text',
          ...mapLarkCardText(
            buttonLabels[index] === option.label ? larkOptionText(option) : buttonLabels[index]!
          )
        },
        behaviors: [
          {
            type: 'callback',
            value: {
              action: 'answer',
              promptId: input.promptId,
              optionId: option.id,
              ...(input.externalId ? { externalId: input.externalId } : {})
            }
          }
        ]
      })
    })
    return makeCard(elements, {
      title: { tag: 'plain_text', ...title },
      template: input.kind === 'approval' ? 'orange' : 'blue'
    })
  }
  return fitCardBodyToLimit(fullBody, make)
}

/** `text`: a question still asked; `note`: how it was answered, or what to do. */
export function buildResolvedPromptCard(input: {
  title: string | LarkCardText
  text?: string
  note: LarkCardText
}): LarkCard2 {
  const make = (text: string): LarkCard2 =>
    makeCard(
      [...(text ? [{ tag: 'markdown', content: text }] : []), { tag: 'markdown', ...input.note }],
      { title: { tag: 'plain_text', ...clipTitle(input.title) }, template: 'grey' }
    )
  return fitCardBodyToLimit(input.text ?? '', make)
}

/** `plain`: the same words without card tags, for the chat list; `file`: those for an attached file. */
type LarkAnswerInput = {
  markdown: string
  message?: string
  plain?: string
  file?: string
  /** Shown under the answer. */
  tookMs?: number
  /** The chat list's words for an answer that has none. */
  botName?: string
}

export async function buildAnswerCard(input: LarkAnswerInput, notice?: string): Promise<LarkCard2> {
  const content = await larkCardMarkdown(input.markdown, input.message)
  const elements: Record<string, unknown>[] = [{ tag: 'markdown', content }]
  if (notice) {
    // Its own element, so a code block the cut left open can't take it in.
    elements.push({ tag: 'markdown', content: notice })
  }
  const { tookMs } = input
  if (tookMs !== undefined) {
    const line = larkCardText((words) =>
      greyText(fillLarkWords(words.took, { time: larkTurnTime(words, tookMs) }))
    )
    elements.push({ tag: 'markdown', ...line })
  }
  const summary = markdownSummaryPreview(input.plain ?? input.markdown, input.botName)
  return makeCard(elements, undefined, summary)
}

/** Short plain words also as text, else a single Card JSON 2.0 when it fits Feishu / Lark limits, else a preview card plus a `reply.md` upload. */
export async function prepareAnswerDelivery(input: LarkAnswerInput): Promise<LarkAnswerDelivery> {
  const fullCard = await buildAnswerCard(input)
  if (await isShortPlainText(input.plain ?? input.markdown)) {
    return { mode: 'card', card: fullCard, text: input.message ?? input.markdown }
  }
  if (cardFits(fullCard)) {
    return { mode: 'card', card: fullCard }
  }
  const plain = input.plain ?? input.markdown
  const notice = '*(Full response attached as `reply.md`.)*'
  let budget = Math.max(1024, LARK_CARD_MAX_BYTES - 2048)
  const clipped = () => truncateUtf8(input.markdown, budget).replace(CUT_TAG, '…')
  // Each card build parses the Markdown again, so cut the text first.
  while (escapedByteLength(clipped()) > LARK_ESCAPED_CARD_MAX_BYTES && budget > 256) {
    budget = Math.floor(budget * 0.75)
  }
  let summaryCard = await buildAnswerCard({ ...input, markdown: clipped() }, notice)
  while (!cardFits(summaryCard) && budget > 256) {
    budget = Math.floor(budget * 0.75)
    summaryCard = await buildAnswerCard({ ...input, markdown: clipped() }, notice)
  }
  return {
    mode: 'file_upload',
    summaryCard,
    fileName: 'reply.md',
    fileBytes: Buffer.from(input.file ?? plain, 'utf-8')
  }
}
