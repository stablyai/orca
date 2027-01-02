import { INLINE_TEXT_SELECTION } from '../../platform/text-selection/inline-text-selection'
import { memo, useContext, useMemo, type ReactNode, type RefObject } from 'react'
import type { RootContent } from 'mdast'
import { Text as NativeText, View, type HostInstance, type ScrollViewInstance } from 'react-native'
import {
  markdownTonesSheet,
  scaledMarkdownText,
  stylesSheet,
  type MarkdownToneName
} from './mobile-markdown-styles'
import { chatStylesSheet, type MarkdownRamp } from './mobile-markdown-chat-ramp'
import {
  renderBlocks,
  type MarkdownBlockContext,
  type MarkdownImageRender
} from './blocks/mobile-markdown-blocks'
import { MarkdownText } from './mobile-markdown-text'
import { MobileMarkdownRemoteImage } from './blocks/MobileMarkdownRemoteImage'
import { MobileMarkdownRemoteImageGate } from './blocks/MobileMarkdownRemoteImageGate'
import { classifyRemoteChatImageUrl } from '#shared/native-chat/media/remote-chat-image-url'
import { MarkdownTextContext, type MarkdownTextSetup } from './mobile-markdown-text-setup'
import { MarkdownLinkHandlerContext } from './links/markdown-link-handler'
import { useMobileMarkdownTree } from './parsing/use-mobile-markdown-tree'
import {
  useMobileMarkdownHeadingAnchors,
  type PendingHeading
} from './links/use-mobile-markdown-heading-anchors'
import { useMobileMarkdownWordFade } from './parsing/mobile-markdown-word-fade'
import type { NativeChatInvocations } from '#shared/native-chat/input/commands/native-chat-invocation-tokens'
import { MobileMarkdownSlackPeopleContext } from './parsing/mobile-markdown-mentions'
import {
  MobileMarkdownLinksContext,
  useNativeChatFileLinkExistsFrom
} from './links/mobile-markdown-links-context'
import type { NativeChatVisualDirective } from '#shared/native-chat/visuals/native-chat-visual-directive'
import { useThemedStyles } from '../../theme/themed-styles'
import { useMobileColors } from '../../theme/use-mobile-color-scheme'
import { useMobileTranslation } from '../../i18n/use-mobile-translation'

type Props = {
  content?: string
  fallback?: string
  /** Makes paragraphs selectable; on native Android it instead turns block selection off. */
  rangeSelectable?: boolean
  /** Forward long presses from interactive Android transcript spans to the message. */
  onLongPress?: () => void
  /** Which sizes the text starts from: the compact base, or the chat's type roles. */
  ramp?: MarkdownRamp
  /** Multiplier for every text size (the reader's text size and pinch); defaults to 1. */
  textScale?: number
  /** Multiplies the prose's line heights; code keeps its own. */
  lineSpacing?: number
  /** The prose's face; code keeps mono. */
  fontFamily?: string
  // File targets call this with relative/absolute path and optional :line(:col); omit on screens without viewer to leave paths plain.
  onOpenFile?: (pathText: string, anchor?: string) => void
  onOpenMail?: (url: string) => void
  /** Leaves bare file paths and code spans plain; only links the author wrote call `onOpenFile`. */
  authoredFileLinksOnly?: boolean
  // Enable ::orca-visual directives only in assistant native-chat prose; keep callback identity stable for memoization.
  renderImage?: MarkdownImageRender
  /** A file's own images: HTML images of any source, linked images and rows of them draw as the
   *  document lays them out. Off for chat, where they stay links. */
  documentImages?: boolean
  /** Auto-load remote https images without tap-to-load (opt-in for GitHub PR/Issue surfaces only). */
  autoLoadRemoteImages?: boolean
  /** Signed addresses to load private images from, by the address in the text. */
  imageUrls?: Record<string, string>
  renderVisual?: (directive: NativeChatVisualDirective, index: number) => ReactNode
  // Close incomplete streaming markup like desktop; diagrams remain code until text stops.
  growing?: boolean
  /** The text may end mid-path: chat file links show only answers already known. */
  streaming?: boolean
  /** A streaming reply: on the page, words fade in as they arrive. */
  fadeWords?: boolean
  /** Chat's math delimiters, `\(…\)` and `\[…\]` as well as `$`, as desktop chat reads them.
   *  GitHub text (PRs, Tasks, files) leaves them off, so `\[Bug\]` stays a bracket. */
  chatMath?: boolean
  /** Expand `:shortcode:` emoji in prose outside code, math, and autolinks. */
  emojiShortcodes?: boolean
  /** The surface under the text: `userMessage` inside your own message's bubble. */
  tone?: MarkdownToneName
  /** The content is a Slack message's drawn form: its mention links draw as mentions. */
  slackMentions?: boolean
  /** A person's own chat message: the commands and skills it invokes draw as chips. */
  invocations?: NativeChatInvocations
  /** The scroll view the text is drawn in: in-page links (`#install`) scroll it to their heading. */
  scrollView?: RefObject<ScrollViewInstance | null>
  initialAnchor?: RefObject<PendingHeading | undefined>
  /** Filled with the blocks drawn, for a reader that tells its place by them. */
  blockViews?: RefObject<MarkdownBlockViews>
}

export type MarkdownBlockViews = Map<RootContent, HostInstance>

/** Opt-in auto-loading for GitHub PR/issue text surfaces. */
function remoteImageRender(imageUrls?: Record<string, string>): MarkdownImageRender {
  return (href, alt, width) =>
    /^https:\/\//i.test(href) ? (
      <MobileMarkdownRemoteImage
        key={href}
        uri={imageUrls?.[href] ?? href}
        href={href}
        alt={alt}
        width={width}
      />
    ) : null
}

/** Safe default for chat/bot/agent surfaces: require tap-to-load before fetching remote images. */
function renderGatedRemoteImage(href: string, alt: string, width?: number): ReactNode {
  const remote = classifyRemoteChatImageUrl(href)
  if (!remote) {
    return null
  }
  return (
    <MobileMarkdownRemoteImageGate
      key={remote.url}
      remote={remote}
      alt={alt}
      renderLoaded={() => <MobileMarkdownRemoteImage uri={remote.url} alt={alt} width={width} />}
    />
  )
}

function MobileMarkdownContent({
  content,
  fallback = '',
  rangeSelectable = false,
  ramp = 'compact',
  textScale = 1,
  lineSpacing = 1,
  fontFamily,
  onOpenFile,
  onOpenMail,
  authoredFileLinksOnly = false,
  renderVisual,
  renderImage,
  autoLoadRemoteImages = false,
  imageUrls,
  documentImages = false,
  growing = false,
  streaming = false,
  fadeWords = false,
  chatMath = false,
  emojiShortcodes = false,
  tone: toneName = 'default',
  slackMentions = false,
  invocations,
  scrollView,
  initialAnchor,
  blockViews
}: Props) {
  const styles = useThemedStyles(ramp === 'chat' ? chatStylesSheet : stylesSheet)
  const tones = useThemedStyles(markdownTonesSheet)
  const colors = useMobileColors()
  const t = useMobileTranslation()
  // Interactive children own their touches and must forward the row action.
  const setup = useContext(MarkdownTextContext)
  const onOpenLink = useContext(MarkdownLinkHandlerContext)
  const links = useContext(MobileMarkdownLinksContext)
  const slackPeople = useContext(MobileMarkdownSlackPeopleContext)
  const fileLinkExists = useNativeChatFileLinkExistsFrom(
    links?.fileLinks ?? null,
    onOpenFile !== undefined,
    streaming
  )
  const detectedFileExists = useNativeChatFileLinkExistsFrom(
    links?.detectedFileLinks ?? null,
    onOpenFile !== undefined,
    streaming
  )
  // Keep the first line's indentation: it can be an indented code block.
  const text = content?.replace(/^\uFEFF?(?:[^\S\n]*\n)*/, '').trimEnd() ?? ''
  const { root, directives, cards } = useMobileMarkdownTree(
    text,
    renderVisual !== undefined,
    growing,
    chatMath,
    {
      fileLinkExists,
      fileLinkRootName: links?.fileLinks?.rootName,
      githubRepo: links?.githubRepo,
      slackMentions,
      slackPeople,
      invocations,
      emojiShortcodes
    },
    documentImages
  )
  const fade = useMobileMarkdownWordFade(root, growing, fadeWords)
  const anchors = useMobileMarkdownHeadingAnchors(root, scrollView, initialAnchor)
  const renderRemoteImage = useMemo(() => remoteImageRender(imageUrls), [imageUrls])
  if (!text) {
    return fallback ? (
      <MarkdownText selectable={rangeSelectable} style={styles.paragraph}>
        {fallback}
      </MarkdownText>
    ) : null
  }
  const tone = tones[toneName]
  const face = fontFamily ? { fontFamily } : null
  const ctx: MarkdownBlockContext = {
    growing,
    chatMath,
    fade,
    onOpenFile,
    onOpenItem: links?.openItem ?? undefined,
    onOpenBotSettings: links?.openBotSettings ?? undefined,
    onOpenLink,
    onOpenMail,
    filePathsLinkedInTree: authoredFileLinksOnly || fileLinkExists !== undefined,
    detectedFileExists,
    tone,
    styles,
    colors,
    t,
    textScale,
    lineSpacing,
    fontFamily,
    listText: [
      styles.listText,
      scaledMarkdownText(styles.listText, textScale, lineSpacing),
      face,
      tone.text
    ],
    listMarker: [
      styles.listMarker,
      scaledMarkdownText(styles.listMarker, textScale, lineSpacing),
      tone.secondary
    ],
    rowLongPress: setup.androidTranscript ? setup.onLongPress : undefined,
    directives,
    cards,
    renderVisual,
    renderImage: renderImage ?? (autoLoadRemoteImages ? renderRemoteImage : renderGatedRemoteImage),
    documentImages,
    mermaidOccurrences: new Map(),
    headingRef: anchors.headingRef,
    onOpenAnchor: anchors.onOpenAnchor,
    blockRef:
      blockViews &&
      ((node) => (view) => {
        if (!view) {
          return
        }
        blockViews.current.set(node, view)
        return () => {
          blockViews.current.delete(node)
        }
      })
  }
  // Native-chat range selection is set on each block; nested inline spans inherit it.
  return (
    <View style={styles.root} onLayout={anchors.onLayout}>
      {renderBlocks(root.children, ctx, {
        style: [
          styles.paragraph,
          scaledMarkdownText(styles.paragraph, textScale, lineSpacing),
          face,
          tone.text
        ],
        selectable: rangeSelectable
      })}
    </View>
  )
}

function MobileMarkdownInner(props: Props): React.JSX.Element | null {
  const { rangeSelectable = false, onLongPress } = props
  // Other Markdown surfaces retain their existing selection behavior.
  const androidTranscript = rangeSelectable && !INLINE_TEXT_SELECTION
  const setup = useMemo<MarkdownTextSetup>(
    () => ({
      TextComponent: NativeText,
      androidTranscript,
      ...(onLongPress ? { onLongPress } : {})
    }),
    [androidTranscript, onLongPress]
  )
  return (
    <MarkdownTextContext.Provider value={setup}>
      <MobileMarkdownContent {...props} />
    </MarkdownTextContext.Provider>
  )
}

export const MobileMarkdown = memo(MobileMarkdownInner)
