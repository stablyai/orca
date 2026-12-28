import { withFrontMatterAsCode } from './mobile-markdown-front-matter'
import { markdownImageLocalPath } from './mobile-markdown-image-source'
import { MobileMarkdownPreviewImage } from './MobileMarkdownPreviewImage'
import type { MobileFilePreviewRpcSender } from '../preview/mobile-file-preview-operations'
import { classifyMobileArtifact } from '../preview/mobile-artifact-kind'
import { useRef } from 'react'
import { ScrollView, type ScrollViewInstance } from 'react-native'
import { useSafeAreaInsets } from 'react-native-safe-area-context'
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
  /** Keep remote images in unsaved drafts out of the paired host’s image loader. */
  remoteImagesAsLinks?: boolean
  onOpenFile?: (pathText: string) => void
  onOpenMail?: (url: string) => void
}

export function MobileFileMarkdownPreview({
  mode,
  relativePath,
  content,
  truncated,
  byteLength,
  initialLine,
  remoteImagesAsLinks,
  client,
  connected,
  worktreeId,
  onOpenFile,
  onOpenMail
}: Props) {
  const styles = useThemedStyles(filePreviewStylesSheet)
  const insets = useSafeAreaInsets()
  const scrollRef = useRef<ScrollViewInstance>(null)
  return mode === 'preview' ? (
    <ScrollView
      ref={scrollRef}
      style={styles.scroll}
      contentContainerStyle={[
        styles.markdownContent,
        { paddingBottom: insets.bottom + spacing.xl }
      ]}
    >
      {truncated ? <MobileFilePreviewTruncatedNote byteLength={byteLength} /> : null}
      <MobileMarkdown
        content={withFrontMatterAsCode(content)}
        textScale={MOBILE_MARKDOWN_DOCUMENT_SCALE}
        onOpenFile={onOpenFile}
        onOpenMail={onOpenMail}
        scrollView={scrollRef}
        documentImages={worktreeId !== undefined}
        renderImage={
          worktreeId
            ? (href, alt, width, layout) => {
                const remote = /^https?:\/\//i.test(href)
                if (remote && remoteImagesAsLinks) {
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
