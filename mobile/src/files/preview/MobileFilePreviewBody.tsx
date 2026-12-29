import { MobileFileMediaPreview } from '../media/MobileFileMediaPreview'
import type { MobileFilePreviewRpcSender } from './mobile-file-preview-operations'
import { useMemo } from 'react'
import { Text, View } from 'react-native'
import { FileText } from 'lucide-react-native'
import type { MobileFilePreviewResult } from './mobile-file-preview-response'
import { MobileFileMarkdownPreview } from '../markdown/MobileFileMarkdownPreview'
import type { MobilePreviewMode } from './documents/MobilePreviewSourceTabs'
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
  MobileStateView,
  type MobileStateAction
} from '../../components/feedback/MobileStateView'
import { useMobileTranslation } from '../../i18n/use-mobile-translation'
import { useThemedStyles } from '../../theme/themed-styles'
import { useWorkspaceRouteHandoff } from '../../navigation/workspace-route-handoff'
import { useMobileMarkdownFileLinkOpener } from '../markdown/use-mobile-markdown-file-link-opener'
import { useMobileMarkdownPreviewLinks } from '../markdown/mobile-markdown-preview-file-links'
import { useMobileMarkdownDocLinks } from '../markdown/use-mobile-markdown-doc-links'
import { MobileMarkdownLinksContext } from '../../components/markdown/links/mobile-markdown-links-context'
import type { MobileFilePreviewRouteParams } from './mobile-file-preview-route'
import {
  refreshTerminalArtifactSourceAfterGrantFailure,
  type MobileTerminalArtifactPreviewSource
} from '../terminal-artifacts/mobile-terminal-artifact-grant-refresh'

type Props = {
  preview: MobileFilePreviewResult
  client?: MobileFilePreviewRpcSender | null
  connected: boolean
  worktreeId?: string
  relativePath: string
  title: string
  editable: boolean
  /** Picked in the nav bar's Preview / Source switch (Markdown, HTML, SVG). */
  previewMode: MobilePreviewMode
  draftContent: string
  saveError: string
  lineColumn: MobileFilePreviewLineColumn | null
  onDraftChange: (content: string) => void
  onImageError: () => void
  /** The route a Markdown file link resolves against; null where links can't open files. */
  linkParams: MobileFilePreviewRouteParams | null
  /** Reports failed Markdown file-link opens. */
  onOpenFileFailed: (message: string) => void
  /** Null where the only retry is a re-dial this document cannot make. */
  onRetry: (() => void) | null
  /** Action offered instead of Retry when inline preview is unsupported (e.g. Share). */
  unavailableAction?: MobileStateAction | null
  onTerminalArtifactSourceRefreshed?: (source: MobileTerminalArtifactPreviewSource) => void
}

export function MobileFilePreviewBody({
  preview,
  linkParams,
  onOpenFileFailed,
  ...options
}: Props) {
  const styles = useThemedStyles(filePreviewStylesSheet)
  const t = useMobileTranslation()
  const router = useWorkspaceRouteHandoff()
  const openFile = useMobileMarkdownFileLinkOpener({
    client: options.client,
    linkParams,
    pushPreviewRoute: router.push,
    onOpenFailed: onOpenFileFailed
  })
  const markdown = preview.status === 'ready' && preview.kind === 'markdown' ? preview.content : ''
  const previewLinks = useMobileMarkdownPreviewLinks(
    options.client,
    linkParams,
    options.connected,
    markdown
  )
  const docLinks = useMobileMarkdownDocLinks({
    client: options.client,
    linkParams,
    connected: options.connected,
    content: markdown,
    pushPreviewRoute: router.push,
    onOpenFailed: onOpenFileFailed
  })
  const markdownLinks = useMemo(() => ({ ...previewLinks, docLinks }), [previewLinks, docLinks])
  if (preview.status === 'loading') {
    return <MobileStateView loading title={preview.message} />
  }
  if (preview.status === 'waiting') {
    return <MobileOfflineState onReconnect={options.onRetry} />
  }
  if (preview.status === 'error') {
    return (
      <MobileLoadErrorState
        error={preview.message}
        onRetry={options.onRetry}
        action={preview.unavailable ? options.unavailableAction : undefined}
      />
    )
  }
  if (preview.status === 'empty') {
    return options.editable ? (
      <EditablePreviewSource {...options} />
    ) : (
      <MobileStateView icon={FileText} title={t('files.filePreviewBody.emptyFile', 'Empty file')} />
    )
  }
  if (preview.kind === 'media') {
    const activeClient = options.client ?? null
    return (
      <MobileFileMediaPreview
        media={preview.media}
        client={activeClient}
        connected={options.connected}
        title={options.title}
        refreshTerminalArtifactSource={
          activeClient
            ? async (source, refusal, signal) => {
                const refreshed = await refreshTerminalArtifactSourceAfterGrantFailure(
                  activeClient,
                  source,
                  refusal,
                  { refreshGrant: true, signal }
                )
                if (refreshed && !signal?.aborted) {
                  options.onTerminalArtifactSourceRefreshed?.(refreshed)
                }
                return refreshed
              }
            : undefined
        }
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
      <MobileMarkdownLinksContext value={markdownLinks}>
        <MobileFileMarkdownPreview
          key={`${options.previewMode}:${linkParams?.anchor ?? ''}`}
          mode={options.previewMode}
          relativePath={options.relativePath}
          client={options.client}
          connected={options.connected}
          worktreeId={options.worktreeId}
          content={preview.content}
          truncated={preview.truncated}
          byteLength={preview.byteLength}
          initialLine={options.lineColumn?.line}
          initialAnchor={linkParams?.anchor}
          onOpenFile={openFile}
        />
      </MobileMarkdownLinksContext>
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
          initialLine={options.lineColumn?.line}
        />
      )

    return preview.kind === 'svg' ? (
      <MobileSvgPreview
        markup={content}
        title={options.title}
        mode={options.previewMode}
        notice={notice}
        renderSource={renderSource}
      />
    ) : (
      <MobileHtmlPreview
        html={content}
        mode={options.previewMode}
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
      initialLine={options.lineColumn?.line}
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
