import type { NativeChatVisualDirective } from '../../../../../src/shared/native-chat/visuals/native-chat-visual-directive'
import {
  nativeChatMountedDirectives,
  withLegacyNativeChatIdeasAsList
} from '../../../../../src/shared/native-chat/visuals/native-chat-visual-markdown'
import type { NativeChatDirectiveBotCard } from '../../../../../src/shared/native-chat/bot-cards/native-chat-bot-card-kind'

// Private-use delimiters, as the preview normalizer's own code placeholders use.
const PLACEHOLDER_PREFIX = '\uE000ORCA_VISUAL_'
const PLACEHOLDER = /^\uE000ORCA_VISUAL_(\d+)\uE000$/
const CARD_PREFIX = '\uE000ORCA_CARD_'
const CARD_PLACEHOLDER = /^\uE000ORCA_CARD_(\d+)\uE000$/

export type MobileMarkdownVisualLines = {
  /** The content with each recognized directive line replaced by a placeholder line. */
  text: string
  directives: NativeChatVisualDirective[]
  /** The bot cards its lines name (a webhook card), each its own placeholder block. */
  cards: NativeChatDirectiveBotCard[]
}

function placeholderFor(index: number): string {
  return `${PLACEHOLDER_PREFIX}${index}\uE000`
}

// Extract assistant visual directives before parser decodes entities/tags and rewrites titles; only non-code top-level marker lines count. Past cap, keep literal text.
export function protectMobileMarkdownVisualLines(raw: string): MobileMarkdownVisualLines {
  const content = withLegacyNativeChatIdeasAsList(raw)
  // Text that already spells a placeholder would alias a real one; it renders no visuals at all.
  if (content.includes(PLACEHOLDER_PREFIX) || content.includes(CARD_PREFIX)) {
    return { text: content, directives: [], cards: [] }
  }
  const mounted = nativeChatMountedDirectives(content)
  if (!mounted.size) {
    return { text: content, directives: [], cards: [] }
  }
  const directives: NativeChatVisualDirective[] = []
  const cards: NativeChatDirectiveBotCard[] = []
  const next = content.split(/\r\n?|\n/)
  for (const [line, directive] of mounted) {
    // Blank neighbours make each placeholder a standalone markdown-it block.
    if (directive.kind === 'webhook') {
      cards.push(directive)
      next[line - 1] = `\n${CARD_PREFIX}${cards.length - 1}\uE000\n`
    } else {
      directives.push(directive.value)
      next[line - 1] = `\n${placeholderFor(directives.length - 1)}\n`
    }
  }
  return { text: next.join('\n'), directives, cards }
}

/** The directive index a parsed line stands for, or null for any other line. */
export function mobileMarkdownVisualPlaceholderIndex(line: string, count: number): number | null {
  const match = PLACEHOLDER.exec(line.trim())
  if (!match) {
    return null
  }
  const index = Number(match[1])
  return index < count ? index : null
}

/** The card index a parsed line stands for, or null for any other line. */
export function mobileMarkdownCardPlaceholderIndex(line: string, count: number): number | null {
  const match = CARD_PLACEHOLDER.exec(line.trim())
  if (!match) {
    return null
  }
  const index = Number(match[1])
  return index < count ? index : null
}
