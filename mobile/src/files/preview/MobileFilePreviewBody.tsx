import { MobileFileMediaPreview } from '../media/MobileFileMediaPreview'
import type { MobileFilePreviewRpcSender } from './mobile-file-preview-operations'
import { Text, View } from 'react-native'
import { FileText } from 'lucide-react-native'
import type { MobileFilePreviewResult } from './mobile-file-preview-response'
import { MobileFileMarkdownPreview } from '../markdown/MobileFileMarkdownPreview'
import type { MarkdownPreviewMode } from '../markdown/MobileMarkdownPreviewModeBar'
import { MobileFilePreviewEditableSource } from './MobileFilePreviewEditableSource'
import { MobileFilePreviewSourceText } from './MobileFilePreviewSourceText'
import type { MobileFilePreviewLineColumn } from './mobile-file-preview-line-column'
import { filePreviewStylesSheet } from './mobile-file-preview-styles'
import { MobilePanZoomImage } from '../media/presentation/MobilePanZoomImage'
import { MobileHtmlPreview } from './documents/MobileHtmlPreview'
import { MobileSvgPreview } from './documents/MobileSvgPreview'
import {
  MobileLoadErrorState,
  MobileOfflineState,
  MobileStateView
} from '../../components/feedback/MobileStateView'
import { useMobileTranslation } from '../../i18n/use-mobile-translation'
import { useThemedStyles } from '../../theme/themed-styles'

type Props = {
  preview: MobileFilePreviewResult
  client?: MobileFilePreviewRpcSender | null
  worktreeId?: string
  relativePath: string
  title: string
  editable: boolean
  /** Picked in the nav bar's Preview / Source switch. */
  markdownMode: MarkdownPreviewMode
  draftContent: string
  saveError: string
  lineColumn: MobileFilePreviewLineColumn | null
  onDraftChange: (content: string) => void
  onImageError: () => void
  onOpenFile?: (pathText: string) => void
  /** Null where the only retry is a re-dial this document cannot make. */
  onRetry: (() => void) | null
}

export function MobileFilePreviewBody({ preview, ...options }: Props) {
  const styles = useThemedStyles(filePreviewStylesSheet)
  const t = useMobileTranslation()
  if (preview.status === 'loading') {
    return <MobileStateView loading title={preview.message} />
  }
  if (preview.status === 'waiting') {
    return <MobileOfflineState onReconnect={options.onRetry} />
  }
  if (preview.status === 'error') {
    return <MobileLoadErrorState error={preview.message} onRetry={options.onRetry} />
  }
  if (preview.status === 'empty') {
    return options.editable ? (
      <EditablePreviewSource {...options} />
    ) : (
      <MobileStateView icon={FileText} title={t('files.filePreviewBody.emptyFile', 'Empty file')} />
    )
  }
  if (preview.kind === 'media') {
    return (
      <MobileFileMediaPreview
        media={preview.media}
        client={options.client ?? null}
        title={options.title}
      />
    )
  }
  if (preview.kind === 'image') {
    return (
      <View style={styles.imageContainer}>
        <MobilePanZoomImage
          uri={preview.dataUri}
          onError={options.onImageError}
          label={t('files.filePreviewBody.imageLabel', '{{title}} image', {
            title: options.title
          })}
        />
      </View>
    )
  }
  if (preview.kind === 'markdown') {
    return options.editable ? (
      <EditablePreviewSource {...options} />
    ) : (
      <MobileFileMarkdownPreview
        mode={options.markdownMode}
        relativePath={options.relativePath}
        client={options.client}
        worktreeId={options.worktreeId}
        content={preview.content}
        truncated={preview.truncated}
        byteLength={preview.byteLength}
        lineColumn={options.lineColumn}
        onOpenFile={options.onOpenFile}
      />
    )
  }
  if ((preview.kind === 'svg' || preview.kind === 'html') && !preview.truncated) {
    const content = options.editable ? options.draftContent : preview.content
    const notice =
      options.editable && options.saveError ? (
        <Text style={styles.previewSaveErrorText}>{options.saveError}</Text>
      ) : null
    const renderSource = () =>
      options.editable ? (
        <EditablePreviewSource {...options} />
      ) : (
        <MobileFilePreviewSourceText
          relativePath={options.relativePath}
          content={preview.content}
          truncated={false}
          byteLength={preview.byteLength}
          lineColumn={options.lineColumn}
        />
      )

    const previewKey = JSON.stringify([
      options.relativePath,
      options.lineColumn?.line,
      options.lineColumn?.column
    ])
    const initialMode = options.lineColumn ? 'source' : 'preview'
    return preview.kind === 'svg' ? (
      <MobileSvgPreview
        key={previewKey}
        markup={content}
        title={options.title}
        initialMode={initialMode}
        notice={notice}
        renderSource={renderSource}
      />
    ) : (
      <MobileHtmlPreview
        key={previewKey}
        html={content}
        initialMode={initialMode}
        notice={notice}
        renderSource={renderSource}
      />
    )
  }
  if (options.editable) {
    return <EditablePreviewSource {...options} />
  }
  return (
    <MobileFilePreviewSourceText
      relativePath={options.relativePath}
      content={preview.content}
      truncated={preview.truncated}
      byteLength={preview.byteLength}
      lineColumn={options.lineColumn}
    />
  )
}

function EditablePreviewSource(options: {
  title: string
  draftContent: string
  saveError: string
  lineColumn: MobileFilePreviewLineColumn | null
  onDraftChange: (content: string) => void
}) {
  return (
    <MobileFilePreviewEditableSource
      title={options.title}
      draftContent={options.draftContent}
      saveError={options.saveError}
      lineColumn={options.lineColumn}
      onDraftChange={options.onDraftChange}
    />
  )
}
