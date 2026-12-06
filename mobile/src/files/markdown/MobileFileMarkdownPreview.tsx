import { MobileMarkdownPreviewImage } from './MobileMarkdownPreviewImage'
import type { MobileFilePreviewRpcSender } from '../preview/mobile-file-preview-operations'
import { classifyMobileArtifact } from '../preview/mobile-artifact-kind'
import { ScrollView } from '../../ui/primitives'
import { MobileMarkdown } from '../../components/markdown/MobileMarkdown'
import { MOBILE_MARKDOWN_DOCUMENT_SCALE } from '../../components/markdown/mobile-markdown-styles'
import {
  MobileFilePreviewSourceText,
  MobileFilePreviewTruncatedNote
} from '../preview/MobileFilePreviewSourceText'
import type { MobilePreviewMode } from '../preview/documents/MobilePreviewSourceTabs'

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
  return mode === 'preview' ? (
    <ScrollView className="flex-1 bg-background" contentContainerClassName="p-4 pb-6">
      {truncated ? <MobileFilePreviewTruncatedNote byteLength={byteLength} /> : null}
      <MobileMarkdown
        content={content}
        textScale={MOBILE_MARKDOWN_DOCUMENT_SCALE}
        onOpenFile={onOpenFile}
        renderImage={
          worktreeId
            ? (href, alt) => {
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
