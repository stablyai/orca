import { withFrontMatterAsCode } from './mobile-markdown-front-matter'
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
  /** Session drafts can contain remote URLs that were never saved to the host. */
  requireRemoteImageApproval?: boolean
  onOpenFile?: (pathText: string) => void
}

export function MobileFileMarkdownPreview({
  mode,
  relativePath,
  content,
  truncated,
  byteLength,
  initialLine,
  requireRemoteImageApproval,
  client,
  connected,
  worktreeId,
  onOpenFile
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
        scrollView={scrollRef}
        documentImages={worktreeId !== undefined}
        renderImage={
          worktreeId
            ? (href, alt, width, layout) => {
                if (!/^https?:\/\//i.test(href)) {
                  const kind = classifyMobileArtifact((href.split(/[?#]/, 1)[0] ?? '').trim())
                  if (kind !== 'image' && kind !== 'vector') {
                    return null
                  }
                }
                return (
                  <MobileMarkdownPreviewImage
                    key={`${worktreeId}:${relativePath}:${href}`}
                    client={client ?? null}
                    connected={connected}
                    requireRemoteImageApproval={requireRemoteImageApproval}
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
