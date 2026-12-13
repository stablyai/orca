// Card JSON 2.0 templates for live-patched status cards, interactive prompts, and final answers.

/** Safe margin below Feishu/Lark's 30 KB interactive card limit. */
export const LARK_CARD_MAX_BYTES = 24 * 1024

export type LarkCard2 = {
  schema: '2.0'
  config: { wide_screen_mode: true; update_multi: true; summary?: { content: string } }
  header?: {
    title: { tag: 'plain_text'; content: string }
    template?: 'blue' | 'wathet' | 'turquoise' | 'green' | 'yellow' | 'orange' | 'red' | 'grey'
  }
  body: { elements: Record<string, unknown>[] }
}

export type LarkCardButtonOption = {
  id: string
  label: string
  style?: 'primary' | 'default' | 'danger'
}

export type LarkAnswerDelivery =
  | { mode: 'card'; card: LarkCard2 }
  | { mode: 'file_upload'; summaryCard: LarkCard2; fileName: string; fileBytes: Buffer }

function makeCard(
  elements: Record<string, unknown>[],
  header?: LarkCard2['header'],
  summary?: string
): LarkCard2 {
  return {
    schema: '2.0',
    config: {
      wide_screen_mode: true,
      update_multi: true,
      ...(summary ? { summary: { content: summary } } : {})
    },
    ...(header ? { header } : {}),
    body: { elements }
  }
}

function footerElement(text: string): Record<string, unknown> {
  const escaped = text.replace(/[<>&]/g, (c) => (c === '<' ? '&lt;' : c === '>' ? '&gt;' : '&amp;'))
  return { tag: 'markdown', content: `<font color="grey">${escaped}</font>` }
}

/** Compact Card JSON 2.0 grey subtext note (Lark has no unboxed context line). */
export function buildNoteCard(text: string): LarkCard2 {
  return makeCard([footerElement(text)], undefined, text)
}

export function buildStatusCard(input: {
  statusText: string
  stepLabel?: string
  botName?: string
  canStop?: boolean
  stopValue?: Record<string, string>
}): LarkCard2 {
  const lines = [input.stepLabel ? `**${input.stepLabel}**` : null, input.statusText].filter(
    (line): line is string => Boolean(line)
  )
  const elements: Record<string, unknown>[] = [{ tag: 'markdown', content: lines.join('\n') }]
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
  return makeCard(elements)
}

const LARK_CARD_TITLE_MAX_BYTES = 256
const LARK_CARD_FOOTER_MAX_BYTES = 256
const LARK_CARD_OPTION_MAX_BYTES = 128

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

function escapeLegendText(text: string): string {
  return text.replace(/[<>&]/g, (c) => (c === '<' ? '&lt;' : c === '>' ? '&gt;' : '&amp;'))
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
          .map((option, index) => `${index + 1}. ${escapeLegendText(option.label)}`)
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

export function buildAnswerCard(input: { markdown: string; footerText?: string }): LarkCard2 {
  return makeCard([
    { tag: 'markdown', content: input.markdown },
    ...(input.footerText ? [footerElement(input.footerText)] : [])
  ])
}

export function serializedCardByteLength(card: LarkCard2): number {
  return Buffer.byteLength(JSON.stringify(card), 'utf-8')
}

/** Returns a single Card JSON 2.0 when <=24 KB, else a preview card plus a `reply.md` upload. */
export function prepareAnswerDelivery(input: {
  markdown: string
  footerText?: string
}): LarkAnswerDelivery {
  const fullCard = buildAnswerCard(input)
  if (serializedCardByteLength(fullCard) <= LARK_CARD_MAX_BYTES) {
    return { mode: 'card', card: fullCard }
  }
  const notice = '\n\n*(Full response attached as `reply.md`.)*'
  let budget = Math.max(1024, LARK_CARD_MAX_BYTES - 2048)
  let summaryCard = buildAnswerCard({
    markdown: `${truncateUtf8(input.markdown, budget)}${notice}`,
    footerText: input.footerText
  })
  while (serializedCardByteLength(summaryCard) > LARK_CARD_MAX_BYTES && budget > 256) {
    budget = Math.floor(budget * 0.75)
    summaryCard = buildAnswerCard({
      markdown: `${truncateUtf8(input.markdown, budget)}${notice}`,
      footerText: input.footerText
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

function truncateUtf8(text: string, maxBytes: number): string {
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
