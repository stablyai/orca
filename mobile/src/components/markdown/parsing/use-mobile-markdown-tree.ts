import type { EmphasisData, Root } from 'mdast'
import { useMemo, useRef } from 'react'
import { linkGitHubReferences } from '#shared/github/markdown/github-reference-links'
import type { MobileMarkdownLinks } from '../links/mobile-markdown-links-context'
import {
  linkNativeChatFilePaths,
  type FileLinkExists
} from '#shared/native-chat/file-access/native-chat-file-link-tree'
import type { NativeChatVisualDirective } from '#shared/native-chat/visuals/native-chat-visual-directive'
import type { NativeChatDirectiveBotCard } from '#shared/native-chat/bot-cards/native-chat-bot-card-kind'
import {
  parseGrowingMobileMarkdownTree,
  type MobileMarkdownTreeCache
} from './mobile-markdown-growing-tree'
import { parseMobileMarkdownTree } from './mobile-markdown-tree'
import {
  createMobileMarkdownSettledCache,
  mobileMarkdownSettledVariantKey
} from './mobile-markdown-settled-cache'
import { protectMobileMarkdownVisualLines } from '../blocks/mobile-markdown-visual-lines'
import {
  drawMobileMarkdownBotMentions,
  drawMobileMarkdownSlackMentions
} from './mobile-markdown-mentions'
import { showSlackBold, showSlackCodeEscapes } from '#shared/connectors/slack-message-markup'
import { showSlackMentionTokens, type ChatPeople } from '#shared/connectors/slack-mention-tokens'
import {
  showNativeChatInvocations,
  type NativeChatInvocations
} from '#shared/native-chat/input/commands/native-chat-invocation-tokens'
import { replaceMdastEmojiShortcodes } from '#shared/markdown/chat-emoji-shortcodes'

const NO_DIRECTIVES: NativeChatVisualDirective[] = []
const NO_CARDS: NativeChatDirectiveBotCard[] = []

const settledTreeCache = createMobileMarkdownSettledCache()
const resolveSettledTree = settledTreeCache.resolve
const storeSettledTree = settledTreeCache.storeLinked

/** Chat links drawn into the tree: host-confirmed file paths and `#123` refs; with
 *  `slackMentions`, a Slack message's mentions, code and bold; with `slackPeople`, Slack's mention
 *  tokens; with `invocations`, the commands and skills a person's message invokes. */
type MobileMarkdownTreeLinks = {
  fileLinkExists: FileLinkExists | undefined
  /** Paths linked only by unverified heuristic fallback, deferred until after invocations. */
  fileLinkIsUnverified?: FileLinkExists
  /** The folder name relative paths resolve from. */
  fileLinkRootName?: string
  githubRepo: MobileMarkdownLinks['githubRepo'] | undefined
  slackMentions?: boolean
  slackPeople?: ChatPeople | null
  invocations?: NativeChatInvocations | null
  emojiShortcodes?: boolean
}

function isStarredEmphasis(node: { type: string; data?: EmphasisData }): boolean {
  return node.data?.starred === true
}

function mentionNode(value: string): { type: string; value: string } {
  return { type: 'mention', value }
}

function invocationNode(value: string): { type: string; value: string; invocation: true } {
  return { type: 'mention', value, invocation: true }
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
    fileLinkIsUnverified,
    fileLinkRootName,
    githubRepo,
    slackMentions = false,
    slackPeople = null,
    invocations = null,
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
  const applyLink = useMemo(
    () => (tree: Root, exists: FileLinkExists | undefined, isUnverified?: FileLinkExists) => {
      drawMobileMarkdownBotMentions(tree)
      if (slackMentions) {
        drawMobileMarkdownSlackMentions(tree)
        showSlackCodeEscapes(tree)
        showSlackBold(tree, isStarredEmphasis)
      } else if (slackPeople) {
        showSlackMentionTokens(tree, slackPeople, mentionNode)
      }
      // Confirmed paths precede invocations; unverified heuristic fallbacks wait until after.
      if (exists && invocations && isUnverified) {
        linkNativeChatFilePaths(
          tree,
          (link) => !isUnverified(link) && exists(link),
          false,
          fileLinkRootName
        )
        showNativeChatInvocations(tree, invocations, invocationNode)
        linkNativeChatFilePaths(tree, (link) => isUnverified(link) && exists(link), false)
      } else {
        if (exists) {
          linkNativeChatFilePaths(tree, exists, false, fileLinkRootName)
        }
        if (invocations) {
          showNativeChatInvocations(tree, invocations, invocationNode)
        }
      }
      if (githubRepo) {
        linkGitHubReferences(tree, githubRepo === 'qualified-only' ? null : githubRepo)
      }
      if (emojiShortcodes) {
        replaceMdastEmojiShortcodes(tree)
      }
    },
    [emojiShortcodes, fileLinkRootName, githubRepo, invocations, slackMentions, slackPeople]
  )
  const link = useMemo(
    () => (tree: Root) => applyLink(tree, fileLinkExists, fileLinkIsUnverified),
    [applyLink, fileLinkExists, fileLinkIsUnverified]
  )
  const hasFileLinkExists = fileLinkExists !== undefined
  const variant = useMemo(
    () =>
      mobileMarkdownSettledVariantKey({
        chatMath,
        documentImages,
        slackMentions,
        slackPeople,
        invocations,
        hasFileLinkExists,
        fileLinkRootName,
        githubRepo,
        emojiShortcodes
      }),
    [
      chatMath,
      documentImages,
      slackMentions,
      slackPeople,
      invocations,
      hasFileLinkExists,
      fileLinkRootName,
      githubRepo,
      emojiShortcodes
    ]
  )
  // Streaming text grows a little each frame; blocks it finished earlier are not parsed again.
  const cache = useRef<MobileMarkdownTreeCache | null>(null)
  const root = useMemo(() => {
    if (!growing) {
      // react-doctor-disable-next-line react-doctor/no-ref-current-in-render
      const previous = cache.current
      // react-doctor-disable-next-line react-doctor/no-ref-current-in-render
      cache.current = null
      if (!fileLinkExists && previous !== null && previous.offset > 0) {
        const parsed = parseGrowingMobileMarkdownTree(
          previous,
          source,
          false,
          chatMath,
          link,
          documentImages
        )
        storeSettledTree({ source, variant, root: parsed.root })
        return parsed.root
      }
      return resolveSettledTree({
        source,
        chatMath,
        documentImages,
        variant,
        fileLinkExists,
        fileLinkIsUnverified,
        parse: () => parseMobileMarkdownTree(source, false, chatMath, undefined, documentImages),
        link: applyLink
      })
    }
    const parsed = parseGrowingMobileMarkdownTree(
      cache.current,
      source,
      true,
      chatMath,
      link,
      documentImages
    )
    // Safe if this render is discarded: a later parse reuses the cache only for text it prefixes.
    // react-doctor-disable-next-line react-doctor/no-ref-current-in-render
    cache.current = parsed.cache
    return parsed.root
  }, [
    source,
    growing,
    chatMath,
    documentImages,
    variant,
    applyLink,
    link,
    fileLinkExists,
    fileLinkIsUnverified
  ])
  return {
    root,
    directives: visualLines?.directives ?? NO_DIRECTIVES,
    cards: visualLines?.cards ?? NO_CARDS
  }
}
