import { createContext } from 'react'
import {
  BOT_CHAT_MENTION_PREFIX,
  botMentionLabel
} from '../../../../../src/shared/bots/bot-mention-context'
import {
  FOLDER_WORKSPACE_MENTION_PREFIX,
  NEW_WORKTREE_MENTION_PREFIX,
  REPO_MENTION_PREFIX,
  WORKTREE_MENTION_PREFIX,
  workspaceMentionLabel
} from '../../../../../src/shared/bots/bot-workspace-mention-context'
import { BOT_ADDRESS_PREFIX } from '../../../../../src/shared/bot-roster'
import {
  SLACK_MENTION_HREF,
  type SlackPeople
} from '../../../../../src/shared/connectors/slack-message-markup'

/** The Slack people the chat knows; with them, Slack's `<@U…>` tokens in its text draw as names. */
export const MobileMarkdownSlackPeopleContext = createContext<SlackPeople | null>(null)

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
const REPO_TOKEN_TEXT = 'Repo: '
const WORKTREE_TOKEN_TEXT = 'Worktree: '
const FOLDER_TOKEN_TEXT = 'Folder: '
const NEW_WORKTREE_TOKEN_TEXT = 'New Worktree: '

/** A picked bot's `[Bot: <name>](bot:<id>)`, or workspace reference, drawn as the desktop's chip. */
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
    if (text.startsWith(REPO_TOKEN_TEXT) && url.startsWith(REPO_MENTION_PREFIX)) {
      return {
        type: 'mention',
        value: workspaceMentionLabel({
          kind: 'repo',
          id: '',
          name: text.slice(REPO_TOKEN_TEXT.length)
        })
      }
    }
    if (text.startsWith(WORKTREE_TOKEN_TEXT) && url.startsWith(WORKTREE_MENTION_PREFIX)) {
      return {
        type: 'mention',
        value: workspaceMentionLabel({
          kind: 'worktree',
          id: '',
          name: text.slice(WORKTREE_TOKEN_TEXT.length)
        })
      }
    }
    if (text.startsWith(FOLDER_TOKEN_TEXT) && url.startsWith(FOLDER_WORKSPACE_MENTION_PREFIX)) {
      return {
        type: 'mention',
        value: workspaceMentionLabel({
          kind: 'folder',
          id: '',
          name: text.slice(FOLDER_TOKEN_TEXT.length)
        })
      }
    }
    if (text.startsWith(NEW_WORKTREE_TOKEN_TEXT) && url.startsWith(NEW_WORKTREE_MENTION_PREFIX)) {
      const name = text.slice(NEW_WORKTREE_TOKEN_TEXT.length)
      const isAuto = url.slice(NEW_WORKTREE_MENTION_PREFIX.length).split('@')[0] === 'auto'
      return {
        type: 'mention',
        value: workspaceMentionLabel({
          kind: 'new-worktree',
          ...(isAuto ? {} : { repoId: 'scoped' }),
          name
        })
      }
    }
    drawMobileMarkdownBotMentions(child)
    return child
  })
}
