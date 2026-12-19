import {
  isTextBlock,
  type NativeChatBlock,
  type NativeChatMessage
} from '../../../../../../src/shared/native-chat/native-chat-types'
import { NATIVE_CHAT_QUOTE_SOURCE_DATASET } from '../../../../../../src/shared/native-chat/input/quotes/native-chat-quote-selection'
import { isNativeChatDirectiveLine } from '../../../../../../src/shared/native-chat/visuals/native-chat-visual-directive'

const REPLY_ID_ATTRIBUTE = 'data-native-chat-reply-id'
const THEMATIC_BREAK = /^ {0,3}([-*_])(?:[ \t]*\1){2,}[ \t]*$/
// One level of parentheses inside the URL, as in `chart_(1).png`; titles in any CommonMark quoting.
const IMAGES_ONLY =
  /^\s*(?:!\[[^\]]*\]\((?:[^()\s]|\([^()\s]*\))*(?:\s+(?:"[^"]*"|'[^']*'|\([^)]*\)))?\)\s*)+$/

/** A reply's quote marker, naming the reply so the selection's ⋯ opens its sheet. */
export function replyQuoteSourceDataSet(messageId: string): Record<string, string> {
  return { ...NATIVE_CHAT_QUOTE_SOURCE_DATASET, nativeChatReplyId: messageId }
}

export function selectedReplyId(source: Element): string | null {
  return source.getAttribute(REPLY_ID_ATTRIBUTE) || null
}

/** Whether Markdown draws anything to select; only rules, images and visuals draw nothing. */
export function drawsSelectableText(markdown: string): boolean {
  return markdown
    .split(/\r?\n/)
    .some(
      (line) =>
        line.trim() !== '' &&
        !THEMATIC_BREAK.test(line) &&
        !IMAGES_ONLY.test(line) &&
        !isNativeChatDirectiveLine(line)
    )
}

/** Whether a long press selects this row's text in place; otherwise it opens the actions sheet. */
export function replyLongPressSelectsText(row: {
  platform: string
  /** A selection tab shares this row's actions, so Copy message and Fork stay one tap away. */
  tabOffered: boolean
  role: NativeChatMessage['role']
  fromAgent: boolean
  /** The prose as drawn, after a bot's quiet marker is taken out. */
  drawnProse: readonly NativeChatBlock[]
}): boolean {
  return (
    row.platform === 'web' &&
    row.tabOffered &&
    row.role === 'assistant' &&
    !row.fromAgent &&
    row.drawnProse.some((block) => isTextBlock(block) && drawsSelectableText(block.text))
  )
}

export type ReplyActionsRegistry = ReturnType<typeof createReplyActionsRegistry>

/** Reply rows that select in place register here, so the selection tab's ⋯ opens the right sheet. */
export function createReplyActionsRegistry() {
  const openers = new Map<string, () => void>()
  const listeners = new Set<() => void>()
  let tabs = 0
  const setTabs = (next: number) => {
    const changed = tabs > 0 !== next > 0
    tabs = next
    if (changed) {
      listeners.forEach((listener) => listener())
    }
  }
  return {
    register: (messageId: string, open: () => void) => {
      openers.set(messageId, open)
      return () => {
        // A remounted row for the same reply may have registered since.
        if (openers.get(messageId) === open) {
          openers.delete(messageId)
        }
      }
    },
    has: (messageId: string) => openers.has(messageId),
    open: (messageId: string): boolean => {
      const open = openers.get(messageId)
      open?.()
      return open !== undefined
    },
    /** A mounted selection tab; while none is, rows keep the long-press sheet. */
    offerTab: () => {
      setTabs(tabs + 1)
      return () => setTabs(tabs - 1)
    },
    tabOffered: () => tabs > 0,
    subscribe: (listener: () => void) => {
      listeners.add(listener)
      return () => void listeners.delete(listener)
    }
  }
}
