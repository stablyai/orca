// What a bot's host sends toward Slack: private local paths are reduced to file names in shared
// places and non-owner DMs, while the host owner's own DM keeps full paths and formats `file://` links.
import type { ConnectorActionArgs } from '../../shared/connector-action-contract'
import {
  SLACK_CARD_LIMITS,
  type SlackCard,
  type SlackCardBlock
} from '../../shared/connector-slack-card'
import type { ConnectorReview } from '../../shared/connector-review-contract'
import type {
  ConnectorEvent,
  ConnectorTurnFor
} from '../../shared/connectors/connector-cloud-contract'
import { isRefOf, slackChannelIdOf } from '../../shared/connector-place-names'
import { isSlackDirectMessage } from '../../shared/connectors/slack-direct-message'
import {
  formatOwnerSlackLocalPaths,
  redactLocalPaths
} from '../../shared/connectors/slack-local-paths'

export const isSlackConversation = (conversation: { source: string } | null | undefined): boolean =>
  conversation?.source === 'slack'

export const isOwnerSlackDirectMessage = (input: {
  conversation?: { source: string; externalId?: string } | null
  turnFor?: ConnectorTurnFor
}): boolean =>
  input.turnFor === 'owner' &&
  input.conversation?.externalId !== undefined &&
  isSlackDirectMessage({
    source: input.conversation.source,
    externalId: input.conversation.externalId
  })

const ownerDmReplyEvents = new WeakSet<ConnectorEvent>()

export function markOwnerDmReplyEvent(event: ConnectorEvent): void {
  ownerDmReplyEvents.add(event)
}

export const isOwnerDmReplyEvent = (event: ConnectorEvent): boolean =>
  event.kind === 'reply' && ownerDmReplyEvents.has(event)

export const slackText = (text: string, preserveLocalPaths = false): string =>
  preserveLocalPaths ? formatOwnerSlackLocalPaths(text) : redactLocalPaths(text)

/** A review's notes as Slack shows them; their paths are repo paths, which stay. */
export function slackReview(review: ConnectorReview, preserveLocalPaths = false): ConnectorReview {
  return {
    ...review,
    comments: review.comments.map((note) => ({
      ...note,
      path: slackText(note.path, preserveLocalPaths),
      body: slackText(note.body, preserveLocalPaths)
    }))
  }
}

const WSL_UNC_OR_URL =
  /(?<url>(?<![\w.+-])[A-Za-z][A-Za-z0-9+.-]{0,31}:\/\/[^\s<>[\]{}`"'|*]+)|(?<wsl>(?<![\w./:~$%-])(?:\\\\|\/\/)wsl(?:\$|\.localhost)(?:[\\/][^\s,<>[\]{}`"'|*]+(?:\s+(?![A-Za-z][A-Za-z0-9+.-]*:\/\/)[^\s,<>[\]{}`"'|*]+(?=[\\/]))*)+)/gi

/** Redacts local paths, including Windows WSL UNC paths (`\\wsl$\...`, `\\wsl.localhost\...`). */
function redactCardText(text: string, preserveLocalPaths = false): string {
  if (preserveLocalPaths) {
    return formatOwnerSlackLocalPaths(text)
  }
  const withoutWslUnc = text.replace(WSL_UNC_OR_URL, (match, ...args) => {
    const groups = args.at(-1)
    if (groups && typeof groups === 'object' && 'url' in groups && groups.url !== undefined) {
      return match
    }
    return match.split(/[\\/]+/).findLast(Boolean) ?? '~'
  })
  return redactLocalPaths(withoutWslUnc)
}

/** Redacts chart keys while preserving uniqueness and the 20-code-point limit if two paths collide. */
function redactUniqueChartLabels(labels: readonly string[], preserveLocalPaths = false): string[] {
  const used = new Set<string>()
  return labels.map((raw) => {
    const base = redactCardText(raw, preserveLocalPaths)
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

function slackCardBlock(block: SlackCardBlock, preserveLocalPaths = false): SlackCardBlock {
  switch (block.type) {
    case 'text':
      return { ...block, text: redactCardText(block.text, preserveLocalPaths) }
    case 'fields':
      return {
        ...block,
        fields: block.fields.map((field) => ({
          label: redactCardText(field.label, preserveLocalPaths),
          value: redactCardText(field.value, preserveLocalPaths)
        }))
      }
    case 'table':
      return {
        ...block,
        caption: redactCardText(block.caption, preserveLocalPaths),
        columns: block.columns.map((column) => redactCardText(column, preserveLocalPaths)),
        rows: block.rows.map((row) =>
          row.map((cell) =>
            typeof cell === 'string' ? redactCardText(cell, preserveLocalPaths) : cell
          )
        )
      }
    case 'chart': {
      if (block.chart.kind === 'pie') {
        const labels = redactUniqueChartLabels(
          block.chart.segments.map((segment) => segment.label),
          preserveLocalPaths
        )
        return {
          ...block,
          title: redactCardText(block.title, preserveLocalPaths),
          chart: {
            ...block.chart,
            segments: block.chart.segments.map((segment, index) => ({
              ...segment,
              label: labels[index]!
            }))
          }
        }
      }
      const categories = redactUniqueChartLabels(block.chart.categories, preserveLocalPaths)
      const names = redactUniqueChartLabels(
        block.chart.series.map((series) => series.name),
        preserveLocalPaths
      )
      return {
        ...block,
        title: redactCardText(block.title, preserveLocalPaths),
        chart: {
          ...block.chart,
          categories,
          series: block.chart.series.map((series, index) => ({
            ...series,
            name: names[index]!
          })),
          ...(block.chart.xLabel === undefined
            ? {}
            : { xLabel: redactCardText(block.chart.xLabel, preserveLocalPaths) }),
          ...(block.chart.yLabel === undefined
            ? {}
            : { yLabel: redactCardText(block.chart.yLabel, preserveLocalPaths) })
        }
      }
    }
    case 'image':
      return { ...block, alt: redactCardText(block.alt, preserveLocalPaths) }
    case 'divider':
      return block
    case 'links':
      return {
        ...block,
        links: block.links.map((link) => ({
          ...link,
          label: redactCardText(link.label, preserveLocalPaths)
        }))
      }
  }
}

function slackCard(card: SlackCard, preserveLocalPaths = false): SlackCard {
  return {
    title: redactCardText(card.title, preserveLocalPaths),
    ...(card.subtitle === undefined
      ? {}
      : { subtitle: redactCardText(card.subtitle, preserveLocalPaths) }),
    blocks: card.blocks.map((block) => slackCardBlock(block, preserveLocalPaths))
  }
}

/** A Slack action's words: its text, title, list items, choices and card display strings. */
export function slackActionArgs(
  args: ConnectorActionArgs,
  options?: { preserveLocalPaths?: boolean }
): ConnectorActionArgs {
  const preserve = options?.preserveLocalPaths ?? false
  return {
    ...args,
    ...(args.text === undefined ? {} : { text: slackText(args.text, preserve) }),
    ...(args.title === undefined ? {} : { title: slackText(args.title, preserve) }),
    ...(args.items === undefined
      ? {}
      : { items: args.items.map((item) => slackText(item, preserve)) }),
    ...(args.choices === undefined
      ? {}
      : { choices: args.choices.map((choice) => slackText(choice, preserve)) }),
    ...(args.card === undefined ? {} : { card: slackCard(args.card, preserve) })
  }
}

/** A reply as it goes to its conversation: scrubbed, notes too, before any folding, when that is Slack. */
export function slackReplyBody<
  T extends {
    conversation: { source: string; externalId?: string }
    text: string
    review?: ConnectorReview
    turnFor?: ConnectorTurnFor
  }
>(body: T): T {
  if (!isSlackConversation(body.conversation)) {
    return body
  }
  const preserve = isOwnerSlackDirectMessage({
    conversation: body.conversation,
    turnFor: body.turnFor
  })
  return {
    ...body,
    text: slackText(body.text, preserve),
    ...(body.review ? { review: slackReview(body.review, preserve) } : {})
  }
}

/** A bot's own post: a Slack channel or `slack:` ref is scrubbed; a Linear issue or ref is not. */
export function slackBotPostBody<T extends { text: string; channelId?: string; ref?: string }>(
  body: T
): T {
  const slack =
    body.channelId !== undefined || (body.ref !== undefined && isRefOf('slack', body.ref))
  return slack ? { ...body, text: redactLocalPaths(body.text) } : body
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
