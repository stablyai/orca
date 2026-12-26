// What a bot's host sends toward Slack: local paths reduced to file names and Markdown tables formatted as lists.
// Files, ids and every other field stay as they are; other sources get the text untouched.
import { botItemQuestionLine, botItemQuestionShape } from '../../shared/bots/items/bot-item-ask'
import { botItemCommentImages } from '../../shared/bots/items/bot-items'
import type { ConnectorActionArgs } from '../../shared/connector-action-contract'
import {
  CONNECTOR_ITEM_ASK_LIMITS,
  type ConnectorItemAskContent,
  type ConnectorItemAskOption,
  type ConnectorItemAskQuestion
} from '../../shared/connector-item-ask-contract'
import {
  SLACK_CARD_LIMITS,
  type SlackCard,
  type SlackCardBlock
} from '../../shared/connector-slack-card'
import type { ConnectorReview } from '../../shared/connector-review-contract'
import { isRefOf, slackChannelIdOf } from '../../shared/connector-place-names'
import { redactLocalPaths } from '../../shared/connectors/slack-local-paths'
import { convertMarkdownTablesForSlack } from '../../shared/connectors/slack-markdown-tables'
import { stripSentImagePromptMarkers } from '../../shared/native-chat/transcript/images/native-chat-sent-image-prompt-markers'

export const isSlackConversation = (conversation: { source: string } | null | undefined): boolean =>
  conversation?.source === 'slack'

/** Scrubs private local paths and converts GFM pipe tables into readable Slack list blocks. */
export function formatSlackText(text: string): string {
  return convertMarkdownTablesForSlack(redactLocalPaths(text))
}

/** A review's notes as Slack shows them; their paths are repo paths, which stay. */
export function slackReview(review: ConnectorReview): ConnectorReview {
  return {
    ...review,
    comments: review.comments.map((note) => ({
      ...note,
      path: redactLocalPaths(note.path),
      body: formatSlackText(note.body)
    }))
  }
}

/** Redacts chart keys while preserving uniqueness and the 20-code-point limit if two paths collide. */
function redactUniqueChartLabels(labels: readonly string[]): string[] {
  const used = new Set<string>()
  return labels.map((raw) => {
    const base = redactLocalPaths(raw)
    if (!used.has(base)) {
      used.add(base)
      return base
    }
    const chars = Array.from(base)
    for (let suffix = 2; ; suffix++) {
      const tag = ` (${suffix})`
      const candidate =
        chars.slice(0, Math.max(1, SLACK_CARD_LIMITS.maxChartLabelChars - tag.length)).join('') +
        tag
      if (!used.has(candidate)) {
        used.add(candidate)
        return candidate
      }
    }
  })
}

function slackCardBlock(block: SlackCardBlock): SlackCardBlock {
  switch (block.type) {
    case 'text':
      return { ...block, text: redactLocalPaths(block.text) }
    case 'fields':
      return {
        ...block,
        fields: block.fields.map((field) => ({
          label: redactLocalPaths(field.label),
          value: redactLocalPaths(field.value)
        }))
      }
    case 'table':
      return {
        ...block,
        caption: redactLocalPaths(block.caption),
        columns: block.columns.map((column) => redactLocalPaths(column)),
        rows: block.rows.map((row) =>
          row.map((cell) => (typeof cell === 'string' ? redactLocalPaths(cell) : cell))
        )
      }
    case 'chart': {
      if (block.chart.kind === 'pie') {
        const labels = redactUniqueChartLabels(block.chart.segments.map((segment) => segment.label))
        return {
          ...block,
          title: redactLocalPaths(block.title),
          chart: {
            ...block.chart,
            segments: block.chart.segments.map((segment, index) => ({
              ...segment,
              label: labels[index]!
            }))
          }
        }
      }
      const categories = redactUniqueChartLabels(block.chart.categories)
      const names = redactUniqueChartLabels(block.chart.series.map((series) => series.name))
      return {
        ...block,
        title: redactLocalPaths(block.title),
        chart: {
          ...block.chart,
          categories,
          series: block.chart.series.map((series, index) => ({
            ...series,
            name: names[index]!
          })),
          ...(block.chart.xLabel === undefined
            ? {}
            : { xLabel: redactLocalPaths(block.chart.xLabel) }),
          ...(block.chart.yLabel === undefined
            ? {}
            : { yLabel: redactLocalPaths(block.chart.yLabel) })
        }
      }
    }
    case 'image':
      return { ...block, alt: redactLocalPaths(block.alt) }
    case 'divider':
      return block
    case 'links':
      return {
        ...block,
        links: block.links.map((link) => ({ ...link, label: redactLocalPaths(link.label) }))
      }
  }
}

function slackCard(card: SlackCard): SlackCard {
  return {
    title: redactLocalPaths(card.title),
    ...(card.subtitle === undefined ? {} : { subtitle: redactLocalPaths(card.subtitle) }),
    blocks: card.blocks.map(slackCardBlock)
  }
}

/** A Slack action's words: its text, title, list items, choices and card display strings. */
export function slackActionArgs(
  args: ConnectorActionArgs,
  options?: { preserveTables?: boolean }
): ConnectorActionArgs {
  return {
    ...args,
    ...(args.text === undefined
      ? {}
      : {
          text: options?.preserveTables ? redactLocalPaths(args.text) : formatSlackText(args.text)
        }),
    ...(args.title === undefined ? {} : { title: redactLocalPaths(args.title) }),
    ...(args.items === undefined
      ? {}
      : { items: args.items.map((item) => redactLocalPaths(item)) }),
    ...(args.choices === undefined
      ? {}
      : { choices: args.choices.map((choice) => redactLocalPaths(choice)) }),
    ...(args.card === undefined ? {} : { card: slackCard(args.card) })
  }
}

/** A reply as it goes to its conversation: scrubbed, notes too, before any folding, when that is Slack. */
export function slackReplyBody<
  T extends { conversation: { source: string }; text: string; review?: ConnectorReview }
>(body: T): T {
  if (!isSlackConversation(body.conversation)) {
    return body
  }
  return {
    ...body,
    text: formatSlackText(body.text),
    ...(body.review ? { review: slackReview(body.review) } : {})
  }
}

/** A bot's own post: a Slack channel or `slack:` ref is scrubbed; a Linear issue or ref is not. */
export function slackBotPostBody<T extends { text: string; channelId?: string; ref?: string }>(
  body: T
): T {
  const slack =
    body.channelId !== undefined || (body.ref !== undefined && isRefOf('slack', body.ref))
  return slack ? { ...body, text: formatSlackText(body.text) } : body
}

// Verbs only Slack has; any other verb is Slack's only when its place is a Slack place by its form.
const SLACK_ONLY_VERBS: ReadonlySet<string> = new Set(['canvas', 'list', 'pin', 'scheduled'])

/** Whether an action's words go to Slack, from what the host knows: the woken conversation for a
 *  reply, the verb, or a ref in Slack's own forms. A bare name only the cloud resolves stays as is. */
export function actionGoesToSlack(input: {
  verb: string
  ref: string | undefined
  title: string | undefined
  conversation: { source: string } | null
}): boolean {
  if (input.verb === 'reply') {
    return isSlackConversation(input.conversation)
  }
  if (SLACK_ONLY_VERBS.has(input.verb)) {
    return true
  }
  const ref = input.ref?.trim()
  if (!ref || input.title !== undefined) {
    return false
  }
  return (
    isRefOf('slack', ref) ||
    ref.startsWith('#') ||
    ref.startsWith('@') ||
    slackChannelIdOf(ref) !== ref
  )
}

export type SlackItemAskSanitizeResult =
  | { ok: true; title: string; content: ConnectorItemAskContent }
  | {
      ok: false
      reason:
        | 'empty_title'
        | 'empty_content'
        | 'indistinguishable_options'
        | 'indistinguishable_prompts'
        | 'invalid_shape'
    }

const L = CONNECTOR_ITEM_ASK_LIMITS
const distinct = (items: readonly string[]) => new Set(items).size === items.length
const cleanField = (s: string, max: number) => redactLocalPaths(s).trim().slice(0, max).trim()

/** Redacts local paths and trims an item-ask card title to the wire length limit. */
export const sanitizeSlackItemAskTitle = (title: string): string =>
  cleanField(title, L.maxTitleChars)

/** Redacts local paths in every item-ask transport field (title, prompts, labels, details, prose),
 *  omits structured supplemental context/images/hidden fields, and fails closed on collisions. */
export function sanitizeSlackItemAskPayload(input: {
  title: string
  questionData: Record<string, unknown>
}): SlackItemAskSanitizeResult {
  const title = sanitizeSlackItemAskTitle(input.title)
  if (!title) {
    return { ok: false, reason: 'empty_title' }
  }
  const shape = botItemQuestionShape(input.questionData)
  if (shape.decisions.length > 0) {
    if (shape.decisions.length > L.maxQuestions) {
      return { ok: false, reason: 'invalid_shape' }
    }
    const questions: ConnectorItemAskQuestion[] = []
    for (const d of shape.decisions) {
      const prompt = redactLocalPaths(d.question).trim()
      if (!prompt || prompt.length > L.maxPromptChars || d.replies.length > L.maxOptions) {
        return { ok: false, reason: 'invalid_shape' }
      }
      const options: ConnectorItemAskOption[] = []
      for (const r of d.replies) {
        const label = redactLocalPaths(r.label).trim()
        if (!label || label.length > L.maxOptionLabelChars) {
          return { ok: false, reason: 'invalid_shape' }
        }
        const detail =
          typeof r.detail === 'string' ? cleanField(r.detail, L.maxOptionDetailChars) : ''
        const rawLabelLength = Math.min(L.maxOptionLabelChars, Math.max(1, r.label.trim().length))
        options.push({ label, ...(detail ? { detail } : {}), rawLabelLength })
      }
      if (!distinct(options.map((o) => o.label))) {
        return { ok: false, reason: 'indistinguishable_options' }
      }
      const rec = d.replies.findIndex((r) => r.recommended)
      const headLength = Math.min(L.maxPromptChars, botItemQuestionLine(d.question).length)
      questions.push({
        prompt,
        headLength,
        options,
        ...(rec !== -1 && rec < options.length ? { recommended: rec } : {}),
        ...(d.multi ? { multi: true } : {})
      })
    }
    return distinct(questions.map((q) => q.prompt))
      ? { ok: true, title, content: { mode: 'structured', questions } }
      : { ok: false, reason: 'indistinguishable_prompts' }
  }
  const raw = typeof input.questionData.text === 'string' ? input.questionData.text : ''
  const text = redactLocalPaths(
    stripSentImagePromptMarkers(raw, botItemCommentImages(input.questionData).length)
  ).trim()
  return !text
    ? { ok: false, reason: 'empty_content' }
    : text.length > L.maxTextChars
      ? { ok: false, reason: 'invalid_shape' }
      : { ok: true, title, content: { mode: 'prose', text } }
}
