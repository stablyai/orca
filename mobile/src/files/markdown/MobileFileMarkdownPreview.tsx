import { MobileMarkdownPreviewImage } from './MobileMarkdownPreviewImage'
import type { MobileFilePreviewRpcSender } from '../preview/mobile-file-preview-operations'
import { classifyMobileArtifact } from '../preview/mobile-artifact-kind'
import { ScrollView } from 'react-native'
import { MobileMarkdown } from '../../components/markdown/MobileMarkdown'
import { MOBILE_MARKDOWN_DOCUMENT_SCALE } from '../../components/markdown/mobile-markdown-styles'
import {
  MobileFilePreviewSourceText,
  MobileFilePreviewTruncatedNote
} from '../preview/MobileFilePreviewSourceText'
import type { MobilePreviewMode } from '../preview/documents/MobilePreviewSourceTabs'
import { filePreviewStylesSheet } from '../preview/mobile-file-preview-styles'
import { useThemedStyles } from '../../theme/themed-styles'

type Props = {
  mode: MobilePreviewMode
  relativePath: string
  content: string
  truncated: boolean
  byteLength: number
  client?: MobileFilePreviewRpcSender | null
  worktreeId?: string
  initialLine?: number
  onOpenFile?: (pathText: string) => void
}

export function MobileFileMarkdownPreview({
  mode,
  relativePath,
  content,
  truncated,
  byteLength,
  initialLine,
  client,
  worktreeId,
  onOpenFile
}: Props) {
  const styles = useThemedStyles(filePreviewStylesSheet)
  return mode === 'preview' ? (
    <ScrollView style={styles.scroll} contentContainerStyle={styles.markdownContent}>
      {truncated ? <MobileFilePreviewTruncatedNote byteLength={byteLength} /> : null}
      <MobileMarkdown
        content={content}
        textScale={MOBILE_MARKDOWN_DOCUMENT_SCALE}
        onOpenFile={onOpenFile}
        documentImages={Boolean(worktreeId)}
        renderImage={
          worktreeId
            ? (href, alt, width, onOpenLink) => {
                if (!/^https?:\/\//i.test(href)) {
                  const kind = classifyMobileArtifact(href.split(/[?#]/, 1)[0] ?? '')
                  if (kind !== 'image' && kind !== 'vector') {
                    return null
                  }
                }
                return (
                  <MobileMarkdownPreviewImage
                    key={`${worktreeId}:${relativePath}:${href}`}
                    client={client ?? null}
                    worktreeId={worktreeId}
                    documentPath={relativePath}
                    href={href}
                    alt={alt}
                    width={width}
                    onOpenLink={onOpenLink}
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
