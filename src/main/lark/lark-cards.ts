// Card JSON 2.0 templates for interactive prompts, notes, and final answers.
import {
  LARK_CARD_MAX_BYTES,
  buildStepsPanel,
  escapeCardHtml,
  formatCardSummary,
  formatSettledStatusTitle,
  formatWorkSummaryTitle,
  makeCard,
  markdownSummaryPreview,
  serializedCardByteLength,
  truncateUtf8,
  type LarkAnswerWorkSummary,
  type LarkCard2,
  type LarkCardStep,
  type LarkSettledStatusKind
} from './lark-progress-cards'

export {
  LARK_CARD_MAX_BYTES,
  buildStatusCard,
  serializedCardByteLength,
  type LarkAnswerWorkSummary,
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

const LARK_CARD_TITLE_MAX_BYTES = 256
const LARK_CARD_FOOTER_MAX_BYTES = 256
const LARK_CARD_OPTION_MAX_BYTES = 128

const SETTLED_STATUS_ICONS: Record<LarkSettledStatusKind, { token: string; color: string }> = {
  done: { token: 'yes_outlined', color: 'green' },
  failed: { token: 'warning_outlined', color: 'red' },
  stopped: { token: 'stop_outlined', color: 'grey' }
}

/** Compact folded status card replacing the live Thinking/Stop card at turn end without the answer text. */
export function buildSettledStatusCard(input: {
  kind: LarkSettledStatusKind
  steps?: readonly LarkCardStep[]
  totalSteps?: number
  totalStepsCapped?: boolean
  tookMs?: number
  footerText?: string
}): LarkCard2 {
  const steps = input.steps?.filter((step) => step.title.trim().length > 0) ?? []
  const title = formatSettledStatusTitle({
    kind: input.kind,
    stepsCount: steps.length,
    totalSteps: input.totalSteps,
    totalStepsCapped: input.totalStepsCapped,
    tookMs: input.tookMs
  })
  const summary = formatCardSummary(title)
  const footerText = input.footerText
    ? truncateUtf8(input.footerText, LARK_CARD_FOOTER_MAX_BYTES)
    : undefined
  const footer = footerText ? [footerElement(footerText)] : []
  const icon = SETTLED_STATUS_ICONS[input.kind]
  const make = (visibleSteps: readonly LarkCardStep[]): LarkCard2 => {
    const primary: Record<string, unknown> =
      visibleSteps.length > 0
        ? buildStepsPanel({ title, steps: visibleSteps, expanded: false })
        : {
            tag: 'div',
            icon: { tag: 'standard_icon', token: icon.token, color: icon.color },
            text: { tag: 'plain_text', content: title, lines: 1 }
          }
    return makeCard([primary, ...footer], undefined, summary, 'compact')
  }
  let card = make(steps)
  let keep = steps.length
  while (keep > 0 && serializedCardByteLength(card) > LARK_CARD_MAX_BYTES) {
    keep = Math.floor(keep / 2)
    card = make(keep > 0 ? steps.slice(-keep) : [])
  }
  return card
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
  const fullBody = hasClippedCollision
    ? [
        input.body.trim(),
        input.options
          .map((option, index) => `${index + 1}. ${escapeCardHtml(option.label)}`)
          .join('\n')
      ]
        .filter(Boolean)
        .join('\n\n')
    : input.body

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
  return fitCardBodyToLimit(input.resolutionText, make, 'Answered.')
}

export function buildAnswerCard(input: {
  markdown: string
  footerText?: string
  workSummary?: LarkAnswerWorkSummary
}): LarkCard2 {
  const steps = input.workSummary?.steps.filter((step) => step.title.trim().length > 0) ?? []
  const elements: Record<string, unknown>[] = []
  if (input.workSummary && steps.length > 0) {
    elements.push(
      buildStepsPanel({
        title: formatWorkSummaryTitle({ ...input.workSummary, steps }),
        steps,
        expanded: false
      })
    )
  }
  elements.push({ tag: 'markdown', content: input.markdown })
  if (input.footerText) {
    elements.push(footerElement(input.footerText))
  }
  return makeCard(elements, undefined, markdownSummaryPreview(input.markdown, input.footerText))
}

/** Returns a single Card JSON 2.0 when <=24 KB, else a preview card plus a `reply.md` upload. */
export function prepareAnswerDelivery(input: {
  markdown: string
  footerText?: string
  workSummary?: LarkAnswerWorkSummary
}): LarkAnswerDelivery {
  const fullCard = buildAnswerCard(input)
  if (serializedCardByteLength(fullCard) <= LARK_CARD_MAX_BYTES) {
    return { mode: 'card', card: fullCard }
  }
  if (input.workSummary && input.workSummary.steps.length > 0) {
    const withoutSummary = buildAnswerCard({
      markdown: input.markdown,
      footerText: input.footerText
    })
    if (serializedCardByteLength(withoutSummary) <= LARK_CARD_MAX_BYTES) {
      return { mode: 'card', card: withoutSummary }
    }
  }
  const notice = '\n\n*(Full response attached as `reply.md`.)*'
  let budget = Math.max(1024, LARK_CARD_MAX_BYTES - 2048)
  let summaryCard = buildAnswerCard({
    markdown: `${truncateUtf8(input.markdown, budget)}${notice}`,
    footerText: input.footerText,
    workSummary: input.workSummary
  })
  while (serializedCardByteLength(summaryCard) > LARK_CARD_MAX_BYTES && budget > 256) {
    budget = Math.floor(budget * 0.75)
    summaryCard = buildAnswerCard({
      markdown: `${truncateUtf8(input.markdown, budget)}${notice}`,
      footerText: input.footerText,
      workSummary: input.workSummary
    })
  }
  if (serializedCardByteLength(summaryCard) > LARK_CARD_MAX_BYTES) {
    summaryCard = buildAnswerCard({ markdown: `${truncateUtf8(input.markdown, budget)}${notice}` })
  }
  return {
    mode: 'file_upload',
    summaryCard,
    fileName: 'reply.md',
    fileBytes: Buffer.from(input.markdown, 'utf-8')
  }
}
