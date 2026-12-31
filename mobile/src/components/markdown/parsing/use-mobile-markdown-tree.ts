import type { EmphasisData, Root } from 'mdast'
import { useMemo, useRef } from 'react'
import { linkGitHubReferences } from '../../../../../src/shared/github/markdown/github-reference-links'
import type { MobileMarkdownLinks } from '../links/mobile-markdown-links-context'
import {
  linkNativeChatFilePaths,
  type FileLinkExists
} from '../../../../../src/shared/native-chat/file-access/native-chat-file-link-tree'
import type { NativeChatVisualDirective } from '../../../../../src/shared/native-chat/visuals/native-chat-visual-directive'
import type { NativeChatDirectiveBotCard } from '../../../../../src/shared/native-chat/bot-cards/native-chat-bot-card-kind'
import {
  parseGrowingMobileMarkdownTree,
  type MobileMarkdownTreeCache
} from './mobile-markdown-growing-tree'
import { parseMobileMarkdownTree } from './mobile-markdown-tree'
import { protectMobileMarkdownVisualLines } from '../blocks/mobile-markdown-visual-lines'
import {
  drawMobileMarkdownBotMentions,
  drawMobileMarkdownSlackMentions
} from './mobile-markdown-mentions'
import {
  showSlackBold,
  showSlackCodeEscapes
} from '../../../../../src/shared/connectors/slack-message-markup'
import {
  showSlackMentionTokens,
  type ChatPeople
} from '../../../../../src/shared/connectors/slack-mention-tokens'
import { replaceMdastEmojiShortcodes } from '../../../../../src/shared/markdown/chat-emoji-shortcodes'

const NO_DIRECTIVES: NativeChatVisualDirective[] = []
const NO_CARDS: NativeChatDirectiveBotCard[] = []

const MAX_SETTLED_TREE_ENTRIES = 256
const MAX_SETTLED_TREE_CHARS = 1_500_000
const MAX_SETTLED_TREE_ENTRY_CHARS = 64_000
type SettledTreeEntry = { readonly root: Root; readonly chars: number }

const settledTrees = new Map<string, SettledTreeEntry>()
let settledTreeChars = 0

function cloneMdastValue(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map(cloneMdastValue)
  }
  if (value && typeof value === 'object') {
    const copy: Record<string, unknown> = {}
    for (const [key, entry] of Object.entries(value)) {
      copy[key] = key === 'position' ? entry : cloneMdastValue(entry)
    }
    return copy
  }
  return value
}

function cloneMdastRoot(root: Root): Root {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: recursive structural clone preserves mdast Root shape
  return cloneMdastValue(root) as Root
}

function readSettledTree(key: string): Root | undefined {
  const hit = settledTrees.get(key)
  if (!hit) {
    return undefined
  }
  settledTrees.delete(key)
  settledTrees.set(key, hit)
  return hit.root
}

function writeSettledTree(key: string, root: Root, chars: number): void {
  const prev = settledTrees.get(key)
  if (prev) {
    settledTreeChars -= prev.chars
    settledTrees.delete(key)
  }
  settledTrees.set(key, { root, chars })
  settledTreeChars += chars
  while (
    settledTrees.size > MAX_SETTLED_TREE_ENTRIES ||
    settledTreeChars > MAX_SETTLED_TREE_CHARS
  ) {
    const oldest = settledTrees.entries().next().value
    if (!oldest) {
      break
    }
    settledTrees.delete(oldest[0])
    settledTreeChars -= oldest[1].chars
  }
}

/** Chat links drawn into the tree: host-confirmed file paths and `#123` refs; with
 *  `slackMentions`, a Slack message's mentions, code and bold; with `slackPeople`, Slack's mention
 *  tokens. */
export type MobileMarkdownTreeLinks = {
  fileLinkExists: FileLinkExists | undefined
  /** The folder name relative paths resolve from. */
  fileLinkRootName?: string
  githubRepo: MobileMarkdownLinks['githubRepo'] | undefined
  slackMentions?: boolean
  slackPeople?: ChatPeople | null
  emojiShortcodes?: boolean
}

function isStarredEmphasis(node: { type: string; data?: EmphasisData }): boolean {
  return node.data?.starred === true
}

function mentionNode(value: string): { type: string; value: string } {
  return { type: 'mention', value }
}

/** The tree MobileMarkdown draws; with `visuals`, directive lines become placeholders. With
 *  `documentImages`, a file's own HTML images stay images (see parseMobileMarkdownTree). */
export function useMobileMarkdownTree(
  text: string,
  visuals: boolean,
  growing: boolean,
  chatMath: boolean,
  {
    fileLinkExists,
    fileLinkRootName,
    githubRepo,
    slackMentions = false,
    slackPeople = null,
    emojiShortcodes = false
  }: MobileMarkdownTreeLinks,
  documentImages = false
): {
  root: Root
  directives: NativeChatVisualDirective[]
  cards: NativeChatDirectiveBotCard[]
} {
  const visualLines = useMemo(
    () => (visuals ? protectMobileMarkdownVisualLines(text) : null),
    [text, visuals]
  )
  const source = visualLines?.text ?? text
  const link = useMemo(
    () => (tree: Root) => {
      drawMobileMarkdownBotMentions(tree)
      if (slackMentions) {
        drawMobileMarkdownSlackMentions(tree)
        showSlackCodeEscapes(tree)
        showSlackBold(tree, isStarredEmphasis)
      } else if (slackPeople) {
        showSlackMentionTokens(tree, slackPeople, mentionNode)
      }
      // Same order as desktop: file links first, so a path's `#` never becomes an issue link.
      if (fileLinkExists) {
        linkNativeChatFilePaths(tree, fileLinkExists, false, fileLinkRootName)
      }
      if (githubRepo) {
        linkGitHubReferences(tree, githubRepo === 'qualified-only' ? null : githubRepo)
      }
      if (emojiShortcodes) {
        replaceMdastEmojiShortcodes(tree)
      }
    },
    [emojiShortcodes, fileLinkExists, fileLinkRootName, githubRepo, slackMentions, slackPeople]
  )
  // Streaming text grows a little each frame; blocks it finished earlier are not parsed again.
  const cache = useRef<MobileMarkdownTreeCache | null>(null)
  const root = useMemo(() => {
    if (!growing && source.length <= MAX_SETTLED_TREE_ENTRY_CHARS) {
      const settledKey = `${chatMath ? 1 : 0}\0${documentImages ? 1 : 0}\0${source}`
      const hit = readSettledTree(settledKey)
      if (hit) {
        // react-doctor-disable-next-line react-doctor/no-ref-current-in-render
        cache.current = null
        const cloned = cloneMdastRoot(hit)
        link(cloned)
        return cloned
      }
      // react-doctor-disable-next-line react-doctor/no-ref-current-in-render
      if (cache.current === null) {
        const base = parseMobileMarkdownTree(source, false, chatMath, undefined, documentImages)
        writeSettledTree(settledKey, base, source.length)
        const cloned = cloneMdastRoot(base)
        link(cloned)
        return cloned
      }
    }
    const parsed = parseGrowingMobileMarkdownTree(
      cache.current,
      source,
      growing,
      chatMath,
      link,
      documentImages
    )
    // Safe if this render is discarded: a later parse reuses the cache only for text it prefixes.
    // react-doctor-disable-next-line react-doctor/no-ref-current-in-render
    cache.current = parsed.cache
    return parsed.root
  }, [source, growing, chatMath, link, documentImages])
  return {
    root,
    directives: visualLines?.directives ?? NO_DIRECTIVES,
    cards: visualLines?.cards ?? NO_CARDS
  }
}
