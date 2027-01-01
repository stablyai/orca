import { createContext, useContext, type ComponentPropsWithoutRef, type ReactNode } from 'react'
import type { Element, ElementContent, Root } from 'hast'
import type { ExtraProps } from 'react-markdown'
import type { CommentMarkdownExtension } from '@/components/comment-markdown/CommentMarkdown'
import { commentMarkdownAllowedTagNames } from '#shared/markdown/comment-markdown-sanitize-schema'
import { botGroupMentionSegments } from '#shared/bots/groups/bot-group-mention-segments'
import {
  BOT_CHAT_MENTION_PREFIX,
  botChatIdLabel,
  botMentionLabel,
  botMentionTokens
} from '#shared/bots/turns/bot-mention-context'
import { botPlainNameMentions } from '#shared/bots/turns/bot-plain-name-mentions'
import { BOT_ADDRESS_PREFIX } from '#shared/bot-roster'
import {
  showSlackBold,
  showSlackCodeEscapes,
  SLACK_MENTION_HREF
} from '#shared/connectors/slack-message-markup'
import { showSlackMentionTokens, type ChatPeople } from '#shared/connectors/slack-mention-tokens'
import { NativeChatClickableBotMention } from './NativeChatClickableBotMention'

/** Room member names whose `@Name` mentions render as chips in this chat's messages. */
export const NativeChatMentionNamesContext = createContext<readonly string[] | null>(null)

const NO_NAMES: readonly string[] = []

/** The names to chip, or none at all; text holding a picked bot's token chips it with no names. */
export function withBoundBotMentions(
  names: readonly string[] | null,
  content: string
): readonly string[] | null {
  if (names?.length) {
    return names
  }
  return content.includes(`](${BOT_ADDRESS_PREFIX}`) ||
    content.includes(`](${BOT_CHAT_MENTION_PREFIX}`)
    ? NO_NAMES
    : null
}

/** A picked chat's current title in a sent message, looked up by id; a chat gone from the bot's list
 *  shows by its id instead. Absent where the chat's bots aren't known. */
export const NativeChatBotChatTitleContext = createContext<
  ((botId: string, chatId: string) => ReactNode) | null
>(null)

/** The people this chat knows; with them, `<@U…>` tokens in its text draw as names. */
export const NativeChatSlackPeopleContext = createContext<ChatPeople | null>(null)

/** Whether `@everyone` is a chip too: a group's, never a bot's own chat. */
export const NativeChatMentionEveryoneContext = createContext(true)

// Hast property sanitize must let through to the span renderer.
const MENTION_PROPERTY = 'dataOrcaMention'
const BOT_CHAT_PROPERTY = 'dataOrcaBotChat'
const BOT_ID_PROPERTY = 'dataOrcaBotId'
const BOT_SERVER_PROPERTY = 'dataOrcaBotServer'
const BOT_CLIENT_PROPERTY = 'dataOrcaBotClient'
const BOT_NAME_PROPERTY = 'dataOrcaBotName'
const BOT_PLAIN_PROPERTY = 'dataOrcaBotPlain'
// Temporary pre-sanitize marker unwrapped during the post-sanitize mention pass.
const SKIP_MENTION_PROPERTY = 'dataOrcaSkipMention'

const REMARK_SKIPPED = new Set([
  'code',
  'inlineCode',
  'heading',
  'link',
  'linkReference',
  'html',
  'math',
  'inlineMath'
])

// HTML elements whose text must never become `@Name` or bare bot mention controls.
const SKIPPED_HAST_TAGS = new Set([
  'a',
  'button',
  'code',
  'h1',
  'h2',
  'h3',
  'h4',
  'h5',
  'h6',
  'kbd',
  'label',
  'math',
  'option',
  'pre',
  'samp',
  'script',
  'select',
  'style',
  'summary',
  'svg',
  'textarea',
  'title'
])

const MATH_CLASSES = new Set(['katex', 'math-inline', 'math-display', 'language-math'])

type MarkdownNode = {
  type: string
  value?: string
  position?: { start?: { offset?: number }; end?: { offset?: number } }
  data?: { hName?: string; hProperties?: Record<string, string> }
  children?: MarkdownNode[]
}

function mentionNode(
  text: string,
  options?: {
    chat?: string
    bot?: boolean
    botId?: string
    server?: string
    client?: string
  }
): MarkdownNode {
  const { chat, bot = false, botId, server, client } = options ?? {}
  return {
    type: 'text',
    value: text,
    data: {
      hName: 'span',
      hProperties: {
        [MENTION_PROPERTY]: bot ? 'bot' : 'true',
        ...(chat ? { [BOT_CHAT_PROPERTY]: chat } : {}),
        ...(botId ? { [BOT_ID_PROPERTY]: botId } : {}),
        ...(server ? { [BOT_SERVER_PROPERTY]: server } : {}),
        ...(client ? { [BOT_CLIENT_PROPERTY]: client } : {})
      }
    }
  }
}

// `[Bot: <name>](bot:<id>)`, a bot picked in a workspace chat, parses as a link; it shows as its chip,
// its name read from the source as the host reads it.
function pickedBot(node: MarkdownNode, source: string): MarkdownNode | null {
  const { start, end } = node.position ?? {}
  if (node.type !== 'link' || start?.offset === undefined || end?.offset === undefined) {
    return null
  }
  const [token] = botMentionTokens(source.slice(start.offset, end.offset))
  if (!token) {
    return null
  }
  return token.chatId
    ? mentionNode(botMentionLabel(token), {
        chat: `${token.id}/${token.chatId}`,
        bot: true,
        botId: token.id
      })
    : mentionNode(botMentionLabel(token), {
        bot: true,
        botId: token.id,
        server: token.server,
        client: token.client
      })
}

function plainText(node: MarkdownNode): string {
  return node.value ?? node.children?.map(plainText).join('') ?? ''
}

// A Slack message's drawn form writes each mention as a link to the marker; its text is the label.
function slackMention(node: MarkdownNode & { url?: string }): MarkdownNode | null {
  return node.type === 'link' && node.url === SLACK_MENTION_HREF
    ? mentionNode(plainText(node))
    : null
}

function rewriteBoundMentions(node: MarkdownNode, source: string, slackMentions: boolean): void {
  if (REMARK_SKIPPED.has(node.type) || !node.children) {
    return
  }
  node.children = node.children.flatMap((child) => {
    const bot = (slackMentions ? slackMention(child) : null) ?? pickedBot(child, source)
    if (bot) {
      return [bot]
    }
    rewriteBoundMentions(child, source, slackMentions)
    return [child]
  })
}

/** Preserves excluded raw-HTML subtree provenance across `rehype-sanitize` when sanitize unwraps
 *  unsupported tags like `<button>`, `<textarea>`, `<select>`, `<label>`, `<style>`, or `<script>`. */
function markExcludedRawHtmlPreSanitize(parent: Root | Element): void {
  for (const child of parent.children) {
    if (child.type !== 'element') {
      continue
    }
    const tag = child.tagName.toLowerCase()
    if (SKIPPED_HAST_TAGS.has(tag) && !commentMarkdownAllowedTagNames.has(tag)) {
      if (child.children.length > 0) {
        child.children = [
          {
            type: 'element',
            tagName: 'span',
            properties: { [SKIP_MENTION_PROPERTY]: 'true' },
            children: child.children
          }
        ]
      }
      continue
    }
    markExcludedRawHtmlPreSanitize(child)
  }
}

function hasSkipMentionMarker(node: Element): boolean {
  return (
    node.properties[SKIP_MENTION_PROPERTY] !== undefined ||
    node.properties['data-orca-skip-mention'] !== undefined
  )
}

function isPureSkipWrapper(node: Element): boolean {
  if (node.tagName.toLowerCase() !== 'span' || !hasSkipMentionMarker(node)) {
    return false
  }
  const keys = Object.keys(node.properties)
  return keys.every((key) => key === SKIP_MENTION_PROPERTY || key === 'data-orca-skip-mention')
}

function stripSkipMentionMarkers(parent: Root | Element): void {
  const nextChildren: ElementContent[] = []
  let changed = false
  for (const child of parent.children) {
    if (child.type === 'element') {
      stripSkipMentionMarkers(child)
      if (isPureSkipWrapper(child)) {
        nextChildren.push(...child.children)
        changed = true
        continue
      }
      if (hasSkipMentionMarker(child)) {
        delete child.properties[SKIP_MENTION_PROPERTY]
        delete child.properties['data-orca-skip-mention']
      }
    }
    if (child.type !== 'doctype') {
      nextChildren.push(child)
    }
  }
  if (changed) {
    parent.children = nextChildren
  }
}

function isSkippedHastElement(node: Element): boolean {
  const tag = node.tagName.toLowerCase()
  if (SKIPPED_HAST_TAGS.has(tag) || hasSkipMentionMarker(node)) {
    return true
  }
  const props = node.properties
  if (
    props[MENTION_PROPERTY] !== undefined ||
    props[BOT_PLAIN_PROPERTY] !== undefined ||
    props['data-orca-mention'] !== undefined ||
    props['data-orca-bot-plain'] !== undefined
  ) {
    return true
  }
  if (tag === 'span') {
    // Ordinary Markdown produces no <span>; skip raw HTML spans, mentions, item links, and KaTeX spans,
    // descending only into Orca's own file-link prose wrapper.
    return (
      props.dataNativeChatFileText === undefined ||
      props.dataOrcaBotItem !== undefined ||
      props.dataOrcaBotWorkSettings !== undefined
    )
  }
  const className = props.className
  return Array.isArray(className) && className.some((name) => MATH_CLASSES.has(String(name)))
}

function plainTextToHastNodes(value: string, plainBotNames: readonly string[]): ElementContent[] {
  if (plainBotNames.length === 0) {
    return [{ type: 'text', value }]
  }
  const segments = botPlainNameMentions(value, plainBotNames)
  if (segments.length === 1 && !segments[0].mention) {
    return [{ type: 'text', value }]
  }
  return segments.map((segment) =>
    segment.mention
      ? {
          type: 'element',
          tagName: 'span',
          properties: {
            [MENTION_PROPERTY]: 'bot-plain',
            [BOT_PLAIN_PROPERTY]: segment.name
          },
          children: [{ type: 'text', value: segment.text }]
        }
      : { type: 'text', value: segment.text }
  )
}

function textNodeToMentionNodes(
  value: string,
  names: readonly string[],
  everyone: boolean,
  plainBotNames: readonly string[]
): ElementContent[] | null {
  if (names.length === 0 && !everyone) {
    const plainNodes = plainTextToHastNodes(value, plainBotNames)
    return plainNodes.length === 1 && plainNodes[0].type === 'text' ? null : plainNodes
  }
  const groupSegments = botGroupMentionSegments(value, names, everyone)
  const nodes: ElementContent[] = []
  let changed = false
  for (const segment of groupSegments) {
    if (!segment.mention) {
      const plainNodes = plainTextToHastNodes(segment.text, plainBotNames)
      if (plainNodes.length !== 1 || plainNodes[0].type !== 'text') {
        changed = true
      }
      nodes.push(...plainNodes)
      continue
    }
    changed = true
    const isBot = segment.match !== 'everyone'
    nodes.push({
      type: 'element',
      tagName: 'span',
      properties: {
        [MENTION_PROPERTY]: isBot ? 'bot' : 'true',
        ...(isBot && segment.text.startsWith('@')
          ? { [BOT_NAME_PROPERTY]: segment.text.slice(1) }
          : {})
      },
      children: [{ type: 'text', value: segment.text }]
    })
  }
  return changed ? nodes : null
}

function linkifyMentionsInHast(
  parent: Root | Element,
  names: readonly string[],
  everyone: boolean,
  plainBotNames: readonly string[]
): void {
  const nextChildren: ElementContent[] = []
  let changed = false
  for (const child of parent.children) {
    if (child.type === 'text') {
      const replaced = textNodeToMentionNodes(child.value, names, everyone, plainBotNames)
      if (replaced) {
        nextChildren.push(...replaced)
        changed = true
      } else {
        nextChildren.push(child)
      }
      continue
    }
    if (child.type === 'element') {
      if (isPureSkipWrapper(child)) {
        stripSkipMentionMarkers(child)
        nextChildren.push(...child.children)
        changed = true
        continue
      }
      if (isSkippedHastElement(child)) {
        stripSkipMentionMarkers(child)
        if (hasSkipMentionMarker(child)) {
          delete child.properties[SKIP_MENTION_PROPERTY]
          delete child.properties['data-orca-skip-mention']
        }
      } else {
        linkifyMentionsInHast(child, names, everyone, plainBotNames)
      }
    }
    if (child.type !== 'doctype') {
      nextChildren.push(child)
    }
  }
  if (changed) {
    parent.children = nextChildren
  }
}

type SpanProps = ComponentPropsWithoutRef<'span'> & ExtraProps

const MENTION_CHIP = 'rounded-sm bg-accent px-0.5 font-medium text-foreground'

function MentionSpan({
  node: _node,
  'data-orca-bot-chat': chat,
  'data-orca-bot-id': botId,
  'data-orca-bot-server': server,
  'data-orca-bot-client': client,
  'data-orca-bot-name': botName,
  'data-orca-bot-plain': botPlain,
  ...props
}: SpanProps & {
  'data-orca-bot-chat'?: string
  'data-orca-bot-id'?: string
  'data-orca-bot-server'?: string
  'data-orca-bot-client'?: string
  'data-orca-bot-name'?: string
  'data-orca-bot-plain'?: string
}): React.JSX.Element {
  if (chat) {
    return <BotChatMentionChip {...props} chat={chat} />
  }
  if (botPlain) {
    return (
      <NativeChatClickableBotMention mentionName={botPlain} plain>
        {props.children}
      </NativeChatClickableBotMention>
    )
  }
  if (botId || botName) {
    return (
      <NativeChatClickableBotMention
        botId={botId}
        server={server}
        client={client}
        mentionName={botName}
        fallbackClassName={MENTION_CHIP}
      >
        {props.children}
      </NativeChatClickableBotMention>
    )
  }
  return 'data-orca-mention' in props ? (
    <span {...props} className={MENTION_CHIP} />
  ) : (
    <span {...props} />
  )
}

/** `@Bot › Chat`: the bot's name as the token saved it, the chat's title as it reads now. */
function BotChatMentionChip({
  chat,
  children
}: ComponentPropsWithoutRef<'span'> & { chat: string }): React.JSX.Element {
  const title = useContext(NativeChatBotChatTitleContext)
  const [botId = '', chatId = ''] = chat.split('/')
  // The text is `@<name> › chat <id start>`; the name part stays, the chat part reads by id.
  const fallback = ` › ${botChatIdLabel(chatId)}`
  const text = typeof children === 'string' ? children : ''
  const label =
    title && text.endsWith(fallback) ? (
      <>
        {text.slice(0, -fallback.length)} › {title(botId, chatId)}
      </>
    ) : (
      children
    )
  return (
    <NativeChatClickableBotMention botId={botId} chatId={chatId} fallbackClassName={MENTION_CHIP}>
      {label}
    </NativeChatClickableBotMention>
  )
}

/** Rewrites bound bot tokens and Slack markup in remark, preserves excluded raw-HTML subtrees
 *  before sanitize, and chips `@Name` / `@everyone` / bare bot display names in one post-sanitize
 *  rehype pass. */
export function createNativeChatMentionExtension(
  names: readonly string[],
  everyone = true,
  slackMentions = false,
  slackPeople: ChatPeople | null = null,
  plainBotNames: readonly string[] = NO_NAMES
): Pick<
  CommentMarkdownExtension,
  | 'remarkPlugins'
  | 'preSanitizeRehypePlugins'
  | 'rehypePlugins'
  | 'sanitizeAttributes'
  | 'components'
> {
  const hasHastMentions = names.length > 0 || everyone || plainBotNames.length > 0
  return {
    remarkPlugins: [
      () => (tree: MarkdownNode, file: { value: unknown }) => {
        if (slackMentions) {
          showSlackCodeEscapes(tree)
          const source = String(file.value)
          showSlackBold(
            tree,
            ({ position }: MarkdownNode) => source[position?.start?.offset ?? -1] === '*'
          )
        }
        if (slackPeople) {
          showSlackMentionTokens(tree, slackPeople, (text) => mentionNode(text))
        }
        rewriteBoundMentions(tree, String(file.value), slackMentions)
      }
    ],
    preSanitizeRehypePlugins: hasHastMentions
      ? [() => (tree: Root) => markExcludedRawHtmlPreSanitize(tree)]
      : [],
    rehypePlugins: hasHastMentions
      ? [() => (tree: Root) => linkifyMentionsInHast(tree, names, everyone, plainBotNames)]
      : [],
    sanitizeAttributes: {
      span: [
        MENTION_PROPERTY,
        BOT_CHAT_PROPERTY,
        BOT_ID_PROPERTY,
        BOT_SERVER_PROPERTY,
        BOT_CLIENT_PROPERTY,
        BOT_NAME_PROPERTY,
        BOT_PLAIN_PROPERTY,
        SKIP_MENTION_PROPERTY
      ]
    },
    components: { span: MentionSpan }
  }
}
