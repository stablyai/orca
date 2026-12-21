import { createContext, type ComponentType } from 'react'
import type { Mention } from 'mdast'
import type MarkdownIt from 'markdown-it'
import {
  botMentionAt,
  botMentionPillLabel
} from '../../../../../src/shared/bots/bot-mention-context'
import type { Token } from '../blocks/mobile-markdown-code-nodes'
import {
  SLACK_MENTION_HREF,
  type SlackPeople
} from '../../../../../src/shared/connectors/slack-message-markup'

/** The Slack people the chat knows; with them, Slack's `<@U…>` tokens in its text draw as names. */
export const MobileMarkdownSlackPeopleContext = createContext<SlackPeople | null>(null)

export const MobileMarkdownBotAvatarContext = createContext<ComponentType<
  NonNullable<Mention['bot']> & { size: number }
> | null>(null)

// Read the picked name before Markdown turns its punctuation into formatting.
export function mobileBotMentions(markdown: MarkdownIt): void {
  markdown.inline.ruler.before('link', 'bot_mention', (state, silent) => {
    if (!state.src.startsWith('[Bot: ', state.pos)) {
      return false
    }
    const picked = botMentionAt(state.src, state.pos)
    if (!picked || picked.end > state.posMax) {
      return false
    }
    if (!silent) {
      const token = state.push('bot_mention', '', 0)
      token.content = botMentionPillLabel(picked)
      token.attrSet('name', picked.name)
      if (!picked.server && !picked.client) {
        token.attrSet('localId', picked.id)
      }
    }
    state.pos = picked.end
    return true
  })
}

export function botMentionNode(token: Token): Mention {
  return {
    type: 'mention',
    value: token.content,
    bot: {
      name: token.attrGet('name') ?? token.content,
      localId: token.attrGet('localId') ?? undefined
    }
  }
}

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
