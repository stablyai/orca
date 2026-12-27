import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { ScrollView, Text, View } from 'react-native'
import { SafeAreaView, useSafeAreaInsets } from 'react-native-safe-area-context'
import { Check, ChevronLeft, Copy, FileText } from 'lucide-react-native'
import { NavBar } from '../../components/nav-bar/NavBar'
import { NavBarButton } from '../../components/nav-bar/NavBarButton'
import { withFrontMatterAsCode } from '../markdown/mobile-markdown-front-matter'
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
import { useMobileCopyFeedback } from '../../platform/clipboard/use-mobile-copy-feedback'
import { triggerError } from '../../platform/haptics/haptics'
import { chatTextAttachmentName } from '../../../../src/shared/native-chat/attachments/native-chat-text-attachment-references'
import { createAttachmentTextPreviewHook } from '../../../../src/shared/attachment-text/use-attachment-text-preview'
import type { AttachmentTextRead } from '../../../../src/shared/attachment-text/attachment-text-source'
import { useMobileMarkdownFileLinkOpener } from '../markdown/use-mobile-markdown-file-link-opener'
import { useMobileMarkdownPreviewLinks } from '../markdown/mobile-markdown-preview-file-links'
import { MobileMarkdownLinksContext } from '../../components/markdown/links/mobile-markdown-links-context'
import { formatPreviewByteLength } from '../preview/mobile-file-preview-response'
import { MobileFilePreviewSourceText } from '../preview/MobileFilePreviewSourceText'
import { MobileHtmlPreview } from '../preview/documents/MobileHtmlPreview'
import {
  MobilePreviewSourceTabs,
  previewSourceSwitchLabels,
  type MobilePreviewMode
} from '../preview/documents/MobilePreviewSourceTabs'
import { filePreviewStylesSheet } from '../preview/mobile-file-preview-styles'
import { spacing } from '../../theme/mobile-theme'
import type { MobileFilePreviewRouteParams } from '../preview/mobile-file-preview-route'
import { AttachmentTextScrollView } from './AttachmentTextScrollView'
import {
  exceedsAttachmentClipboardFrame,
  formatAttachmentPreviewError
} from './MobileChatAttachmentPreview'
import { useRetryOnReadyResource } from '../preview/use-mobile-file-preview-load'
import {
  TEXT_ATTACHMENT_HOST_UPDATE_ERROR,
  useMobileChatAttachmentReader,
  useStableMobileChatAttachmentReader
} from './mobile-chat-attachment-read'
import {
  readMobileChatAttachmentDocument,
  type MobileChatAttachmentDocumentContent
} from './mobile-chat-attachment-document-read'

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
  ready,
  hostId
}: {
  path: string
  read: AttachmentTextRead
  ready: boolean
  hostId: string
}) {
  const t = useMobileTranslation()
  const stableRead = useStableMobileChatAttachmentReader(read)
  const { source, revision, error, demand, retry } = useAttachmentTextPreview(path, stableRead)
  useRetryOnReadyResource(ready ? read : null, revision > 0 && error === '', retry)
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
  kind
}: {
  params: MobileFilePreviewRouteParams
  kind: 'markdown' | 'html'
}) {
  const styles = useThemedStyles(filePreviewStylesSheet)
  const t = useMobileTranslation()
  const locale = useMobileUiLocale()
  const executionHost = useWorkspaceExecutionHost()
  const router = useWorkspaceRouteHandoff()
  const { copyText, copiedText, copiedLabel, copyAnnouncement } = useMobileCopyFeedback()
  const { client, state: clientState } = useWorkspaceClient(params.hostId)
  const path = params.absolutePath ?? ''
  const name = chatTextAttachmentName(
    path,
    t('chat.textAttachmentPreview.pastedText', 'Pasted text')
  )
  const read = useMobileChatAttachmentReader(client, clientState)
  const insets = useSafeAreaInsets()
  const { message: toast, showToast } = useTransientToast()
  const [mode, setMode] = useState<MobilePreviewMode>('preview')
  const [attempt, setAttempt] = useState(0)
  const [state, setState] = useState<State>({ status: 'loading' })
  const stateRef = useRef(state)
  const loadedKeyRef = useRef<string | null>(null)
  useEffect(() => {
    stateRef.current = state
  })

  useEffect(() => {
    const loadKey = `${path}\0${attempt}`
    if (loadedKeyRef.current === loadKey && stateRef.current.status === 'ready') {
      return
    }
    if (!client || clientState !== 'connected') {
      setState({ status: 'waiting' })
      return
    }
    loadedKeyRef.current = loadKey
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
  const markdownLinks = useMobileMarkdownPreviewLinks(
    client,
    linkParams,
    clientState === 'connected',
    state.status === 'ready' ? state.content : ''
  )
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
  const labels =
    state.status === 'ready' && hasContent
      ? previewSourceSwitchLabels({ ...state, kind }, false, t)
      : null
  const canCopy = state.status === 'ready' && !state.truncated && state.content.length > 0
  const copied = state.status === 'ready' && copiedText === state.content
  const copy = () => {
    if (state.status !== 'ready' || state.truncated || state.content.length === 0) {
      return
    }
    if (exceedsAttachmentClipboardFrame(state.content)) {
      triggerError()
      showToast(
        t(
          'chat.textAttachmentPreview.copyFrame',
          'Full Copy for this attachment needs the upcoming phone update.'
        )
      )
      return
    }
    void copyText(state.content, () => {
      triggerError()
      showToast(t('components.sourceCopyButton.couldNotCopy', "Couldn't copy"))
    })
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
  } else if (state.truncated && (kind === 'html' || mode === 'source')) {
    body = (
      <>
        {kind === 'html' ? (
          <Text style={[styles.truncatedBar, { paddingBottom: spacing.sm }]}>
            {t('chat.attachmentPreview.tooLarge', 'This file is too large to preview.')}
          </Text>
        ) : null}
        <ChatAttachmentPagedSource
          path={path}
          read={read}
          ready={client !== null && clientState === 'connected'}
          hostId={params.hostId}
        />
      </>
    )
  } else if (kind === 'html' || mode === 'source') {
    const renderSource = () => (
      <MobileFilePreviewSourceText
        relativePath={name}
        content={state.content}
        truncated={false}
        byteLength={state.byteLength}
      />
    )
    body =
      kind === 'html' ? (
        <MobileHtmlPreview html={state.content} mode={mode} renderSource={renderSource} />
      ) : (
        renderSource()
      )
  } else {
    body = (
      <ScrollView
        style={styles.scroll}
        contentContainerStyle={[
          styles.markdownContent,
          { paddingBottom: insets.bottom + spacing.xl }
        ]}
      >
        {state.truncated ? (
          <Text style={styles.truncatedNote}>
            {t(
              'chat.attachmentPreview.markdownTruncated',
              'Showing first {{loaded}} of {{total}}. Tap Source for the rest.',
              {
                loaded: formatPreviewByteLength(state.loadedBytes, t, locale),
                total: formatPreviewByteLength(state.byteLength, t, locale)
              }
            )}
          </Text>
        ) : null}
        <MobileMarkdownLinksContext value={markdownLinks}>
          <MobileMarkdown
            content={withFrontMatterAsCode(state.content)}
            textScale={MOBILE_MARKDOWN_DOCUMENT_SCALE}
            onOpenFile={openFile}
            authoredFileLinksOnly={params.confined === '1'}
          />
        </MobileMarkdownLinksContext>
      </ScrollView>
    )
  }

  return (
    <View style={styles.container}>
      {copyAnnouncement}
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
                icon={copied ? Check : Copy}
                accessibilityLabel={copied ? copiedLabel : t('common.copy', 'Copy')}
                onPress={copy}
              />
            ) : null
          }
          accessory={
            labels ? (
              <MobilePreviewSourceTabs mode={mode} onModeChange={setMode} {...labels} />
            ) : null
          }
        />
      </SafeAreaView>
      {body}
      <TransientToast message={toast} bottomInset={insets.bottom} />
    </View>
  )
}
