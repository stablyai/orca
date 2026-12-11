import { useCallback, useEffect, useMemo, useState } from 'react'
import { ScrollView, Text, View } from 'react-native'
import { SafeAreaView, useSafeAreaInsets } from 'react-native-safe-area-context'
import { ChevronLeft, Copy, FileText } from 'lucide-react-native'
import { NavBar } from '../../components/nav-bar/NavBar'
import { NavBarButton } from '../../components/nav-bar/NavBarButton'
import { MobileMarkdown } from '../../components/markdown/MobileMarkdown'
import { MOBILE_MARKDOWN_DOCUMENT_SCALE } from '../../components/markdown/mobile-markdown-styles'
import {
  MobileLoadErrorState,
  MobileOfflineState,
  MobileStateView
} from '../../components/feedback/MobileStateView'
import { TransientToast, useTransientToast } from '../../components/feedback/TransientToast'
import { HostUpdateNotice } from '../../host-update-notice/HostUpdateNotice'
import { useWorkspaceExecutionHost } from '../../navigation/workspace-execution-host'
import { useWorkspaceRouteHandoff } from '../../navigation/workspace-route-handoff'
import { useWorkspaceClient } from '../../worktree/execution-hosts/use-workspace-client'
import { useForceReconnect } from '../../transport/connection/host-client-hooks'
import { connectionRetryAction } from '../../transport/connection/connection-retry-action'
import { useMobileTranslation, useMobileUiLocale } from '../../i18n/use-mobile-translation'
import { useThemedStyles } from '../../theme/themed-styles'
import { recomputeOn } from '../../hooks/recompute-on'
import { MOBILE_BRIDGE_MAX_FRAME_BYTES } from '../../../../src/shared/mobile-bridge/mobile-bridge-frame-bytes'
import { useClipboardWriter } from '../../platform/clipboard/clipboard'
import { triggerError } from '../../platform/haptics/haptics'
import { chatTextAttachmentName } from '../../../../src/shared/native-chat/attachments/native-chat-text-attachment-references'
import { createAttachmentTextPreviewHook } from '../../../../src/shared/attachment-text/use-attachment-text-preview'
import type { AttachmentTextRead } from '../../../../src/shared/attachment-text/attachment-text-source'
import { useMobileMarkdownFileLinkOpener } from '../markdown/use-mobile-markdown-file-link-opener'
import { formatPreviewByteLength } from '../preview/mobile-file-preview-response'
import { MobileFilePreviewSourceText } from '../preview/MobileFilePreviewSourceText'
import {
  MobilePreviewSourceTabs,
  type MobilePreviewMode
} from '../preview/documents/MobilePreviewSourceTabs'
import {
  MobileHtmlPreview,
  MobileHtmlPreviewFullScreenButton
} from '../preview/documents/MobileHtmlPreview'
import { filePreviewStylesSheet } from '../preview/mobile-file-preview-styles'
import { spacing } from '../../theme/mobile-theme'
import type { MobileFilePreviewRouteParams } from '../preview/mobile-file-preview-route'
import { AttachmentTextScrollView } from './AttachmentTextScrollView'
import {
  formatAttachmentPreviewError,
  MobileChatAttachmentPreview
} from './MobileChatAttachmentPreview'
import {
  createMobileChatAttachmentReader,
  TEXT_ATTACHMENT_HOST_UPDATE_ERROR
} from './mobile-chat-attachment-read'
import {
  readMobileChatAttachmentDocument,
  type MobileChatAttachmentDocumentContent
} from './mobile-chat-attachment-document-read'
import type { MobileChatAttachmentDocumentFormat } from './mobile-chat-attachment-viewer'

const useAttachmentTextPreview = createAttachmentTextPreviewHook({
  useState,
  useEffect,
  useCallback
})

type State =
  | { status: 'loading' }
  | { status: 'waiting' }
  | ({ status: 'ready' } & MobileChatAttachmentDocumentContent)
  | { status: 'error'; message: string }

function ChatAttachmentPagedSource({
  path,
  read,
  hostId
}: {
  path: string
  read: AttachmentTextRead
  hostId: string
}) {
  const t = useMobileTranslation()
  const { source, revision, error, demand, retry } = useAttachmentTextPreview(path, read)
  if (error === TEXT_ATTACHMENT_HOST_UPDATE_ERROR) {
    return (
      <HostUpdateNotice
        variant="screen"
        hostId={hostId}
        feature={t(
          'chat.textAttachmentPreview.hostUpdateFeature',
          'Text attachments need a newer version.'
        )}
      />
    )
  }
  if (error) {
    return <MobileLoadErrorState error={formatAttachmentPreviewError(error, t)} onRetry={retry} />
  }
  return <AttachmentTextScrollView source={source} revision={revision} demand={demand} />
}

export function MobileChatAttachmentDocumentPreview({
  params,
  format
}: {
  params: MobileFilePreviewRouteParams
  format: MobileChatAttachmentDocumentFormat
}) {
  const styles = useThemedStyles(filePreviewStylesSheet)
  const t = useMobileTranslation()
  const locale = useMobileUiLocale()
  const executionHost = useWorkspaceExecutionHost()
  const router = useWorkspaceRouteHandoff()
  const clipboard = useClipboardWriter()
  const { client, state: clientState } = useWorkspaceClient(params.hostId)
  const path = params.absolutePath ?? ''
  const name = chatTextAttachmentName(
    path,
    t('chat.textAttachmentPreview.pastedText', 'Pasted text')
  )
  const connectedAt = client?.getLastConnectedAt()
  const generation = client?.getGeneration?.()
  const read = useMemo(
    () =>
      recomputeOn([connectedAt, generation, clientState], () =>
        createMobileChatAttachmentReader(client)
      ),
    [client, connectedAt, generation, clientState]
  )
  const insets = useSafeAreaInsets()
  const { message: toast, showToast } = useTransientToast()
  const [mode, setMode] = useState<MobilePreviewMode>('preview')
  const [attempt, setAttempt] = useState(0)
  const [state, setState] = useState<State>({ status: 'loading' })

  useEffect(() => {
    if (!client || clientState !== 'connected') {
      setState({ status: 'waiting' })
      return
    }
    const controller = new AbortController()
    setState({ status: 'loading' })
    void readMobileChatAttachmentDocument(read, path, controller.signal).then(
      (result) => !controller.signal.aborted && setState({ status: 'ready', ...result }),
      (error: unknown) =>
        !controller.signal.aborted &&
        setState({
          status: 'error',
          message: error instanceof Error ? error.message : 'Unable to open attachment. Try again.'
        })
    )
    return () => {
      controller.abort()
    }
  }, [attempt, client, clientState, path, read])

  const linkParams = useMemo<MobileFilePreviewRouteParams>(
    () => ({ ...params, ...(executionHost ? { executionHost } : {}) }),
    [executionHost, params]
  )
  const openFile = useMobileMarkdownFileLinkOpener({
    client,
    linkParams,
    pushPreviewRoute: router.push,
    onOpenFailed: showToast
  })
  const retry = useCallback(() => setAttempt((count) => count + 1), [])
  const forceReconnect = useForceReconnect()
  const reconnect = useMemo(
    () =>
      connectionRetryAction({
        hostId: params.hostId,
        needsReconnect: state.status === 'waiting' || clientState !== 'connected',
        forceReconnect,
        reload: retry
      }),
    [clientState, forceReconnect, params.hostId, retry, state.status]
  )
  const hasContent = state.status === 'ready' && state.content.length > 0
  const canCopy = state.status === 'ready' && !state.truncated && state.content.length > 0
  const copy = useCallback(() => {
    if (state.status !== 'ready' || state.truncated || state.content.length === 0) {
      return
    }
    if (
      new TextEncoder().encode(JSON.stringify({ value: state.content })).length + 4096 >
      MOBILE_BRIDGE_MAX_FRAME_BYTES
    ) {
      triggerError()
      showToast(
        t(
          'chat.textAttachmentPreview.copyFrame',
          'Full Copy for this attachment needs the upcoming phone update.'
        )
      )
      return
    }
    void clipboard.writeText(state.content).then(
      () => showToast(t('common.copied', 'Copied')),
      () => {
        triggerError()
        showToast(t('components.sourceCopyButton.couldNotCopy', "Couldn't copy"))
      }
    )
  }, [clipboard, showToast, state, t])

  // Like workspace files, partial HTML is not rendered (a cut-off document can drop closing tags or styles); the text viewer keeps its full-source Copy.
  if (format === 'html' && state.status === 'ready' && state.truncated) {
    return <MobileChatAttachmentPreview params={params} />
  }
  let body: React.ReactNode
  if (state.status === 'loading') {
    body = (
      <MobileStateView loading title={t('chat.attachmentPreview.loading', 'Loading attachment…')} />
    )
  } else if (state.status === 'waiting') {
    body = <MobileOfflineState onReconnect={reconnect} />
  } else if (state.status === 'error') {
    body =
      state.message === TEXT_ATTACHMENT_HOST_UPDATE_ERROR ? (
        <HostUpdateNotice
          variant="screen"
          hostId={params.hostId}
          feature={t(
            'chat.textAttachmentPreview.hostUpdateFeature',
            'Text attachments need a newer version.'
          )}
        />
      ) : (
        <MobileLoadErrorState
          error={formatAttachmentPreviewError(state.message, t)}
          onRetry={retry}
        />
      )
  } else if (!hasContent) {
    body = (
      <MobileStateView icon={FileText} title={t('files.filePreviewBody.emptyFile', 'Empty file')} />
    )
  } else {
    const ready = state
    const renderSource = () =>
      ready.truncated ? (
        <ChatAttachmentPagedSource path={path} read={read} hostId={params.hostId} />
      ) : (
        <MobileFilePreviewSourceText
          relativePath={name}
          content={ready.content}
          truncated={false}
          byteLength={ready.byteLength}
        />
      )
    if (format === 'html') {
      body = <MobileHtmlPreview html={ready.content} mode={mode} renderSource={renderSource} />
    } else if (mode === 'source') {
      body = renderSource()
    } else {
      body = (
        <ScrollView
          style={styles.scroll}
          contentContainerStyle={[
            styles.markdownContent,
            { paddingBottom: insets.bottom + spacing.xl }
          ]}
        >
          {ready.truncated ? (
            <Text style={styles.truncatedNote}>
              {t(
                'chat.attachmentPreview.markdownTruncated',
                'Showing first {{loaded}} of {{total}}. Tap Source for the rest.',
                {
                  loaded: formatPreviewByteLength(ready.loadedBytes, t, locale),
                  total: formatPreviewByteLength(ready.byteLength, t, locale)
                }
              )}
            </Text>
          ) : null}
          <MobileMarkdown
            content={ready.content}
            textScale={MOBILE_MARKDOWN_DOCUMENT_SCALE}
            onOpenFile={openFile}
          />
        </ScrollView>
      )
    }
  }

  return (
    <View style={styles.container}>
      <SafeAreaView edges={['top']} style={styles.header}>
        <NavBar
          leading={
            <NavBarButton
              icon={ChevronLeft}
              accessibilityLabel={t('common.back', 'Back')}
              onPress={() => router.back()}
            />
          }
          title={name}
          fileTitle
          subtitle={
            state.status === 'ready'
              ? formatPreviewByteLength(state.byteLength, t, locale)
              : undefined
          }
          trailing={
            canCopy ? (
              <NavBarButton
                icon={Copy}
                accessibilityLabel={t('common.copy', 'Copy')}
                onPress={copy}
              />
            ) : null
          }
          accessory={
            hasContent ? (
              <MobilePreviewSourceTabs
                mode={mode}
                onModeChange={setMode}
                {...(format === 'html'
                  ? {
                      previewLabel: t(
                        'components.htmlPreview.previewRenderedHtml',
                        'Preview rendered HTML'
                      ),
                      sourceLabel: t('components.htmlPreview.viewHtmlSource', 'View HTML source')
                    }
                  : {
                      previewLabel: t(
                        'files.fileMarkdownPreview.viewPreview',
                        'View rendered Markdown preview'
                      ),
                      sourceLabel: t('files.fileMarkdownPreview.viewSource', 'View Markdown source')
                    })}
                trailing={
                  format === 'html' && mode === 'preview' && state.status === 'ready' ? (
                    <MobileHtmlPreviewFullScreenButton
                      html={state.content}
                      title={name}
                      onLeave={() => router.back()}
                    />
                  ) : null
                }
              />
            ) : null
          }
        />
      </SafeAreaView>
      {body}
      <TransientToast message={toast} bottomInset={insets.bottom} />
    </View>
  )
}
