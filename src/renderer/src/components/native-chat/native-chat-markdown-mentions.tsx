import { createContext, useContext, type ComponentPropsWithoutRef, type ReactNode } from 'react'
import type { ExtraProps } from 'react-markdown'
import type { CommentMarkdownExtension } from '@/components/comment-markdown/CommentMarkdown'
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
const SKIPPED = new Set([
  'code',
  'inlineCode',
  'heading',
  'link',
  'linkReference',
  'html',
  'math',
  'inlineMath'
])

const VOID_HTML_TAGS = new Set([
  'area',
  'base',
  'br',
  'col',
  'embed',
  'hr',
  'img',
  'input',
  'link',
  'meta',
  'param',
  'source',
  'track',
  'wbr'
])

const RAW_HTML_TOKEN = /<!--[\s\S]*?-->|<(\/?)([A-Za-z][A-Za-z0-9:-]*)(?:\s[^<>]*?)?(\/?)>/g

function collectClosingTagCounts(children: readonly MarkdownNode[]): Map<string, number> {
  const counts = new Map<string, number>()
  for (const child of children) {
    if (child.type !== 'html' || !child.value) {
      continue
    }
    RAW_HTML_TOKEN.lastIndex = 0
    let match: RegExpExecArray | null
    while ((match = RAW_HTML_TOKEN.exec(child.value)) !== null) {
      const [, slash, rawName] = match
      if (slash === '/' && rawName) {
        const tag = rawName.toLowerCase()
        counts.set(tag, (counts.get(tag) ?? 0) + 1)
      }
    }
  }
  return counts
}

function advanceRawHtmlStack(
  htmlValue: string,
  openStack: string[],
  remainingClosings: Map<string, number>
): void {
  RAW_HTML_TOKEN.lastIndex = 0
  let match: RegExpExecArray | null
  while ((match = RAW_HTML_TOKEN.exec(htmlValue)) !== null) {
    const [, slash, rawName, selfClosing] = match
    if (!rawName) {
      continue
    }
    const tag = rawName.toLowerCase()
    if (slash === '/') {
      const remaining = remainingClosings.get(tag) ?? 0
      if (remaining > 0) {
        remainingClosings.set(tag, remaining - 1)
      }
      const openIndex = openStack.lastIndexOf(tag)
      if (openIndex !== -1) {
        openStack.length = openIndex
      }
      continue
    }
    if (selfClosing === '/' || VOID_HTML_TAGS.has(tag)) {
      continue
    }
    // Only open a raw HTML region when a matching closing tag exists in this sibling list so unpaired `<tag>` text cannot suppress mentions for the rest of a paragraph.
    const availableClosings = remainingClosings.get(tag) ?? 0
    const alreadyOpen = openStack.filter((entry) => entry === tag).length
    if (availableClosings > alreadyOpen) {
      openStack.push(tag)
    }
  }
}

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
    name?: string
    plain?: string
  }
): MarkdownNode {
  const { chat, bot = false, botId, server, client, name, plain } = options ?? {}
  return {
    type: 'text',
    value: text,
    data: {
      hName: 'span',
      hProperties: {
        [MENTION_PROPERTY]: plain ? 'bot-plain' : bot ? 'bot' : 'true',
        ...(chat ? { [BOT_CHAT_PROPERTY]: chat } : {}),
        ...(botId ? { [BOT_ID_PROPERTY]: botId } : {}),
        ...(server ? { [BOT_SERVER_PROPERTY]: server } : {}),
        ...(client ? { [BOT_CLIENT_PROPERTY]: client } : {}),
        ...(name ? { [BOT_NAME_PROPERTY]: name } : {}),
        ...(plain ? { [BOT_PLAIN_PROPERTY]: plain } : {})
      }
    }
  }
}

function plainTextNodes(value: string, plainBotNames: readonly string[]): MarkdownNode[] {
  if (plainBotNames.length === 0) {
    return [{ type: 'text', value }]
  }
  return botPlainNameMentions(value, plainBotNames).map((segment) =>
    segment.mention
      ? mentionNode(segment.text, { plain: segment.name })
      : { type: 'text', value: segment.text }
  )
}

function mentionNodes(
  value: string,
  names: readonly string[],
  everyone: boolean,
  plainBotNames: readonly string[]
): MarkdownNode[] {
  return botGroupMentionSegments(value, names, everyone).flatMap((segment) => {
    if (!segment.mention) {
      return plainTextNodes(segment.text, plainBotNames)
    }
    const isBot = segment.match !== 'everyone'
    return [
      mentionNode(segment.text, {
        bot: isBot,
        ...(isBot && segment.text.startsWith('@') ? { name: segment.text.slice(1) } : {})
      })
    ]
  })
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

function splitMentions(
  node: MarkdownNode,
  names: readonly string[],
  everyone: boolean,
  source: string,
  slackMentions: boolean,
  plainBotNames: readonly string[],
  insideRawHtml = false
): void {
  if (SKIPPED.has(node.type) || !node.children) {
    return
  }
  const openRawHtmlStack: string[] = []
  const remainingClosings = insideRawHtml ? null : collectClosingTagCounts(node.children)
  node.children = node.children.flatMap((child) => {
    if (child.type === 'html' && child.value !== undefined && remainingClosings) {
      advanceRawHtmlStack(child.value, openRawHtmlStack, remainingClosings)
      return [child]
    }
    const inRawHtml = insideRawHtml || openRawHtmlStack.length > 0
    if (inRawHtml) {
      return [child]
    }
    if (child.type === 'text' && child.value !== undefined && !child.data) {
      return mentionNodes(child.value, names, everyone, plainBotNames)
    }
    const bot = (slackMentions ? slackMention(child) : null) ?? pickedBot(child, source)
    if (bot) {
      return [bot]
    }
    splitMentions(child, names, everyone, source, slackMentions, plainBotNames, false)
    return [child]
  })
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

/** Chips room members' `@Name`s and clickable plain-text bot mentions; with `slackMentions`, a Slack
 *  message's mentions, code and bold too; with `slackPeople`, Slack's mention tokens. */
export function createNativeChatMentionExtension(
  names: readonly string[],
  everyone = true,
  slackMentions = false,
  slackPeople: ChatPeople | null = null,
  plainBotNames: readonly string[] = NO_NAMES
): Pick<CommentMarkdownExtension, 'remarkPlugins' | 'sanitizeAttributes' | 'components'> {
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
        splitMentions(tree, names, everyone, String(file.value), slackMentions, plainBotNames)
      }
    ],
    sanitizeAttributes: {
      span: [
        MENTION_PROPERTY,
        BOT_CHAT_PROPERTY,
        BOT_ID_PROPERTY,
        BOT_SERVER_PROPERTY,
        BOT_CLIENT_PROPERTY,
        BOT_NAME_PROPERTY,
        BOT_PLAIN_PROPERTY
      ]
    },
    components: { span: MentionSpan }
  }
}
