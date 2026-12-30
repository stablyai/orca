import type MarkdownIt from 'markdown-it'
import type StateInline from 'markdown-it/lib/rules_inline/state_inline.mjs'
import { createContext } from 'react'
import {
  BOT_CHAT_MENTION_PREFIX,
  botMentionLabel,
  botMentionAt
} from '../../../../../src/shared/bots/turns/bot-mention-context'
import { BOT_ADDRESS_PREFIX } from '../../../../../src/shared/bot-roster'
import { isEscapedAt } from '../../../../../src/shared/markdown/markdown-plain-delimiters'
import { SLACK_MENTION_HREF } from '../../../../../src/shared/connectors/slack-message-markup'
import type { ChatPeople } from '../../../../../src/shared/connectors/slack-mention-tokens'

/** The people the chat knows; with them, `<@U…>` tokens in its text draw as names. */
export const MobileMarkdownSlackPeopleContext = createContext<ChatPeople | null>(null)

type MarkdownNode = { type: string; value?: string; url?: string; children?: MarkdownNode[] }

function plainText(node: MarkdownNode): string {
  return node.value ?? node.children?.map(plainText).join('') ?? ''
}

/** A Slack message's drawn form writes each mention as a link to the marker: drawn as a mention. */
export function drawMobileMarkdownSlackMentions(node: MarkdownNode): void {
  if (!node.children) {
    return
  }
  node.children = node.children.map((child) => {
    if (child.type === 'link' && child.url === SLACK_MENTION_HREF) {
      return { type: 'mention', value: plainText(child) }
    }
    drawMobileMarkdownSlackMentions(child)
    return child
  })
}

const BOT_TOKEN_TEXT = 'Bot: '

/** A picked bot's `[Bot: <name>](bot:<id>)`, or one of its chats', drawn as the desktop's `@` chip. */
export function drawMobileMarkdownBotMentions(node: MarkdownNode): void {
  if (!node.children) {
    return
  }
  node.children = node.children.map((child) => {
    const text = child.type === 'link' ? plainText(child) : ''
    const url = child.url ?? ''
    if (
      text.startsWith(BOT_TOKEN_TEXT) &&
      (url.startsWith(BOT_ADDRESS_PREFIX) || url.startsWith(BOT_CHAT_MENTION_PREFIX))
    ) {
      const name = text.slice(BOT_TOKEN_TEXT.length)
      const chatId = url.startsWith(BOT_CHAT_MENTION_PREFIX) ? url.split('/')[1] : undefined
      return { type: 'mention', value: botMentionLabel({ name, chatId }) }
    }
    drawMobileMarkdownBotMentions(child)
    return child
  })
}

type BotLabels = {
  scanned: number
  codeDepth: number
}

/** Keep HTML code on its normal path, reading each emitted token at most once. */
function inHtmlCode(state: StateInline, labels: BotLabels): boolean {
  while (labels.scanned < state.tokens.length) {
    const token = state.tokens[labels.scanned++]!
    if (token.type === 'html_inline') {
      if (/^<code(?:\s|>)/i.test(token.content)) {
        labels.codeDepth++
      } else if (/^<\/code\s*>/i.test(token.content) && labels.codeDepth) {
        labels.codeDepth--
      }
    }
  }
  return labels.codeDepth > 0
}

/** A saved picker label is literal text, even when its name contains Markdown. */
export function mobileMarkdownBotLabels(markdown: MarkdownIt): void {
  const cache = new WeakMap<StateInline, BotLabels>()
  markdown.inline.ruler.before('link', 'bot_label', (state, silent) => {
    // The Windows path rule can consume the backslash of an escaped opener.
    if (
      !state.env.chatMath ||
      !state.src.startsWith('[Bot: ', state.pos) ||
      isEscapedAt(state.src, state.pos)
    ) {
      return false
    }
    const bot = botMentionAt(state.src, state.pos)
    if (!bot || bot.end > state.posMax) {
      return false
    }
    let labels = cache.get(state)
    if (!labels) {
      labels = { scanned: 0, codeDepth: 0 }
      cache.set(state, labels)
    }
    if (inHtmlCode(state, labels)) {
      return false
    }
    if (!silent) {
      const href = state.src.slice(state.src.lastIndexOf('(', bot.end - 1) + 1, bot.end - 1)
      state.push('link_open', 'a', 1).attrSet('href', href)
      state.push('text', '', 0).content = BOT_TOKEN_TEXT + bot.name
      state.push('link_close', 'a', -1)
    }
    state.pos = bot.end
    return true
  })
}
