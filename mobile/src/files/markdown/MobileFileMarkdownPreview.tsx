import { withFrontMatterAsCode } from './mobile-markdown-front-matter'
import { markdownImageLocalPath } from './mobile-markdown-image-source'
import { MobileMarkdownPreviewImage } from './MobileMarkdownPreviewImage'
import type { MobileFilePreviewRpcSender } from '../preview/mobile-file-preview-operations'
import { classifyMobileArtifact } from '../preview/mobile-artifact-kind'
import { useRef } from 'react'
import {
  ScrollView,
  type NativeScrollEvent,
  type NativeSyntheticEvent,
  type ScrollViewInstance
} from 'react-native'
import { useSafeAreaInsets } from 'react-native-safe-area-context'
import type { PendingHeading } from '../../components/markdown/links/use-mobile-markdown-heading-anchors'
import { MobileMarkdown } from '../../components/markdown/MobileMarkdown'
import { MOBILE_MARKDOWN_DOCUMENT_SCALE } from '../../components/markdown/mobile-markdown-styles'
import {
  MobileFilePreviewSourceText,
  MobileFilePreviewTruncatedNote
} from '../preview/MobileFilePreviewSourceText'
import type { MobilePreviewMode } from '../preview/documents/MobilePreviewSourceTabs'
import { filePreviewStylesSheet } from '../preview/mobile-file-preview-styles'
import { spacing } from '../../theme/mobile-theme'
import { useThemedStyles } from '../../theme/themed-styles'
import { useMarkdownPreviewPlace } from './use-markdown-preview-place'

type Props = {
  mode: MobilePreviewMode
  relativePath: string
  content: string
  truncated: boolean
  byteLength: number
  client?: MobileFilePreviewRpcSender | null
  connected: boolean
  worktreeId?: string
  initialLine?: number
  initialAnchor?: string
  onOpenFile?: (pathText: string, anchor?: string) => void
  /** Drafts have no file existence checks and leave remote images as links. */
  sessionDraft?: boolean
  onOpenMail?: (url: string) => void
}

export function MobileFileMarkdownPreview({
  mode,
  relativePath,
  content,
  truncated,
  byteLength,
  initialLine,
  initialAnchor,
  sessionDraft,
  client,
  connected,
  worktreeId,
  onOpenFile,
  onOpenMail
}: Props) {
  const styles = useThemedStyles(filePreviewStylesSheet)
  const insets = useSafeAreaInsets()
  const scrollRef = useRef<ScrollViewInstance>(null)
  const pendingAnchor = useRef<PendingHeading | undefined>(
    initialAnchor ? { anchor: initialAnchor } : undefined
  )
  const drawn = withFrontMatterAsCode(content)
  const { blockViews, onContentSizeChange, stopFollowing } = useMarkdownPreviewPlace({
    scrollView: scrollRef,
    content: drawn,
    shown: mode === 'preview',
    pendingAnchor
  })
  const onScroll = ({ nativeEvent }: NativeSyntheticEvent<NativeScrollEvent>) => {
    const pending = pendingAnchor.current
    if (!pending) {
      return
    }
    // A heading near the end can only scroll as far as the last screenful.
    const { contentOffset, contentSize, layoutMeasurement } = nativeEvent
    const limit = Math.max(0, contentSize.height - layoutMeasurement.height)
    if (pending.top === undefined || Math.abs(Math.min(pending.top, limit) - contentOffset.y) > 1) {
      stopFollowing()
    }
  }
  return mode === 'preview' ? (
    <ScrollView
      onPointerDown={stopFollowing}
      onKeyDownCapture={stopFollowing}
      onScroll={initialAnchor ? onScroll : undefined}
      scrollEventThrottle={initialAnchor ? 16 : undefined}
      onContentSizeChange={onContentSizeChange}
      ref={scrollRef}
      style={styles.scroll}
      contentContainerStyle={[
        styles.markdownContent,
        { paddingBottom: insets.bottom + spacing.xl }
      ]}
    >
      {truncated ? <MobileFilePreviewTruncatedNote byteLength={byteLength} /> : null}
      <MobileMarkdown
        content={drawn}
        textScale={MOBILE_MARKDOWN_DOCUMENT_SCALE}
        onOpenFile={onOpenFile}
        onOpenMail={onOpenMail}
        authoredFileLinksOnly={sessionDraft}
        scrollView={scrollRef}
        initialAnchor={initialAnchor ? pendingAnchor : undefined}
        blockViews={blockViews}
        documentImages={worktreeId !== undefined}
        renderImage={
          worktreeId
            ? (href, alt, width, layout) => {
                const remote = /^https?:\/\//i.test(href)
                if (remote && sessionDraft) {
                  return null
                }
                if (!remote) {
                  const kind = classifyMobileArtifact(markdownImageLocalPath(href))
                  if (kind !== 'image' && kind !== 'vector') {
                    return null
                  }
                }
                return (
                  <MobileMarkdownPreviewImage
                    key={`${worktreeId}:${relativePath}:${href}`}
                    client={client ?? null}
                    connected={connected}
                    worktreeId={worktreeId}
                    documentPath={relativePath}
                    href={href}
                    alt={alt}
                    width={width}
                    layout={layout}
                  />
                )
              }
            : undefined
        }
      />
    </ScrollView>
  ) : (
    <MobileFilePreviewSourceText
      relativePath={relativePath}
      content={content}
      truncated={truncated}
      byteLength={byteLength}
      initialLine={initialLine}
    />
  )
}
