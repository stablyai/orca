// Card JSON 1.0 templates (supported in both classic /messenger/ and /next/messenger/).

/** Safe margin below Feishu/Lark's 30 KB interactive card limit. */
export const LARK_CARD_MAX_BYTES = 24 * 1024

export type LarkCard = {
  config: { wide_screen_mode: true; update_multi: true }
  header?: {
    title: { tag: 'plain_text'; content: string }
    template?: 'blue' | 'wathet' | 'turquoise' | 'green' | 'yellow' | 'orange' | 'red' | 'grey'
  }
  elements: Record<string, unknown>[]
}

export type LarkCardButtonOption = {
  id: string
  label: string
  style?: 'primary' | 'default' | 'danger'
}

export type LarkAnswerDelivery =
  | { mode: 'card'; card: LarkCard }
  | { mode: 'file_upload'; summaryCard: LarkCard; fileName: string; fileBytes: Buffer }

function makeCard(elements: Record<string, unknown>[], header?: LarkCard['header']): LarkCard {
  return {
    config: { wide_screen_mode: true, update_multi: true },
    ...(header ? { header } : {}),
    elements
  }
}

function footerElement(text: string): Record<string, unknown> {
  const escaped = text.replace(/[<>&]/g, (c) => (c === '<' ? '&lt;' : c === '>' ? '&gt;' : '&amp;'))
  return { tag: 'markdown', content: `<font color='grey'>${escaped}</font>` }
}

function actionButton(input: {
  label: string
  style?: 'primary' | 'default' | 'danger'
  value: Record<string, string>
}): Record<string, unknown> {
  return {
    tag: 'button',
    type: input.style ?? 'default',
    text: { tag: 'plain_text', content: input.label },
    value: input.value
  }
}

export function buildStatusCard(input: {
  statusText: string
  stepLabel?: string
  botName?: string
  canStop?: boolean
  stopValue?: Record<string, string>
}): LarkCard {
  const lines = [input.stepLabel ? `**${input.stepLabel}**` : null, input.statusText].filter(
    (line): line is string => Boolean(line)
  )
  const elements: Record<string, unknown>[] = [{ tag: 'markdown', content: lines.join('\n') }]
  if (input.canStop && input.stopValue) {
    elements.push({
      tag: 'action',
      actions: [actionButton({ label: 'Stop', value: input.stopValue })]
    })
  }
  if (input.botName) {
    elements.push(footerElement(input.botName))
  }
  return makeCard(elements)
}

export function buildPromptCard(input: {
  promptId: string
  kind: 'approval' | 'question'
  title: string
  body: string
  options: readonly LarkCardButtonOption[]
  footerText?: string
}): LarkCard {
  const elements: Record<string, unknown>[] = input.body.trim()
    ? [{ tag: 'markdown', content: input.body }]
    : []
  if (input.options.length > 0) {
    elements.push({
      tag: 'action',
      actions: input.options.map((option) =>
        actionButton({
          label: option.label,
          style: option.style,
          value: { action: 'answer', promptId: input.promptId, optionId: option.id }
        })
      )
    })
  }
  if (input.footerText) {
    elements.push(footerElement(input.footerText))
  }
  return makeCard(elements, {
    title: { tag: 'plain_text', content: input.title },
    template: input.kind === 'approval' ? 'orange' : 'blue'
  })
}

export function buildResolvedPromptCard(input: {
  title: string
  resolutionText: string
  footerText?: string
}): LarkCard {
  const elements: Record<string, unknown>[] = [
    { tag: 'markdown', content: input.resolutionText },
    ...(input.footerText ? [footerElement(input.footerText)] : [])
  ]
  return makeCard(elements, {
    title: { tag: 'plain_text', content: input.title },
    template: 'grey'
  })
}

export function buildAnswerCard(input: { markdown: string; footerText?: string }): LarkCard {
  return makeCard([
    { tag: 'markdown', content: input.markdown },
    ...(input.footerText ? [footerElement(input.footerText)] : [])
  ])
}

export function serializedCardByteLength(card: LarkCard): number {
  return Buffer.byteLength(JSON.stringify(card), 'utf-8')
}

/** Returns a single Card JSON 1.0 when <=24 KB, else a preview card plus a `reply.md` upload. */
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
