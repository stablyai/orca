import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { ScrollView, Text, View } from 'react-native'
import { SafeAreaView, useSafeAreaInsets } from 'react-native-safe-area-context'
import { Check, ChevronLeft, Copy, FileText } from 'lucide-react-native'
import { NavBar } from '../../components/nav-bar/NavBar'
import { NavBarButton } from '../../components/nav-bar/NavBarButton'
import { withFrontMatterAsCode } from '../markdown/mobile-markdown-front-matter'
import { MobileMarkdown } from '../../components/markdown/MobileMarkdown'
import { MOBILE_MARKDOWN_DOCUMENT_SCALE } from '../../components/markdown/mobile-markdown-styles'
import { MobileLoadErrorState, MobileStateView } from '../../components/feedback/MobileStateView'
import { MobileOfflineState } from '../../components/host-connection/MobileOfflineState'
import { TransientToast, useTransientToast } from '../../components/feedback/TransientToast'
import { HostUpdateNotice } from '../../host-update-notice/HostUpdateNotice'
import { invalidAttachmentReply } from './mobile-chat-attachment-errors'
import { useAppActive } from '../../hooks/use-now'
import { useRouteShown } from '../../navigation/route-shown'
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
import {
  TEXT_ATTACHMENT_HOST_UPDATE_ERROR,
  useMobileChatAttachmentReader,
  useStableMobileChatAttachmentReader
} from './mobile-chat-attachment-read'
import {
  readMobileChatAttachmentDocument,
  type AttachmentDocumentLoad,
  type MobileChatAttachmentDocumentContent
} from './mobile-chat-attachment-document-read'

const useAttachmentTextPreview = createAttachmentTextPreviewHook({
  useState,
  useEffect,
  useCallback,
  startPaused: true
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
  visible,
  reconnect,
  hostId
}: {
  path: string
  read: AttachmentTextRead
  ready: boolean
  visible: boolean
  reconnect: (() => void) | null
  hostId: string
}) {
  const t = useMobileTranslation()
  const stableRead = useStableMobileChatAttachmentReader(read)
  const shown = useRouteShown()
  const { source, revision, error, demand, retry } = useAttachmentTextPreview(path, stableRead)
  const lastReader = useRef(read)
  useLayoutEffect(() => {
    if (visible && ready && lastReader.current !== read) {
      lastReader.current = read
      source.setViewportPaused(true)
      if (error) {
        retry()
        return
      }
    }
    source.setViewportPaused(!visible || !ready)
  }, [error, read, ready, retry, source, visible])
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
  return (
    <AttachmentTextScrollView
      source={source}
      revision={revision}
      demand={demand}
      visible={shown}
      offline={ready ? null : <MobileOfflineState onReconnect={reconnect} />}
    />
  )
}

function useAttachmentDocument(hostId: string, path: string, kind: 'markdown' | 'html') {
  const { client, state: clientState } = useWorkspaceClient(hostId)
  const read = useMobileChatAttachmentReader(client, clientState)
  const shown = useRouteShown()
  const active = useAppActive()
  const visible = active && shown
  const canLoad = kind !== 'html' || visible
  const [attempt, setAttempt] = useState(0)
  const [state, setState] = useState<State>({ status: 'loading' })
  const loadRef = useRef<(AttachmentDocumentLoad & { key: string; settled?: number }) | null>(null)

  useEffect(() => {
    if (!canLoad) {
      return
    }
    const key = `${hostId}\0${path}`
    if (loadRef.current?.key !== key) {
      loadRef.current = { key }
    }
    const load = loadRef.current
    if (load.settled === attempt) {
      return
    }
    if (!read.connected) {
      setState({ status: 'waiting' })
      return
    }
    const controller = new AbortController()
    setState({ status: 'loading' })
    void readMobileChatAttachmentDocument(read, path, controller.signal, load).then(
      (result) => {
        if (!controller.signal.aborted) {
          load.settled = attempt
          setState({ status: 'ready', ...result })
        }
      },
      (error: unknown) => {
        if (controller.signal.aborted) {
          return
        }
        if (kind === 'html' && invalidAttachmentReply(error)) {
          load.partial = undefined
          load.settled = attempt
        }
        setState({
          status: 'error',
          message: error instanceof Error ? error.message : 'Unable to open attachment. Try again.'
        })
      }
    )
    return () => {
      controller.abort()
    }
  }, [attempt, canLoad, hostId, kind, path, read])

  const retry = useCallback(() => setAttempt((count) => count + 1), [])
  return { client, read, state, retry, visible }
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
  const path = params.absolutePath ?? ''
  const name = chatTextAttachmentName(
    path,
    t('chat.textAttachmentPreview.pastedText', 'Pasted text')
  )
  const { client, read, state, retry, visible } = useAttachmentDocument(params.hostId, path, kind)
  const insets = useSafeAreaInsets()
  const { message: toast, showToast } = useTransientToast()
  const [mode, setMode] = useState<MobilePreviewMode>('preview')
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
    read.connected,
    state.status === 'ready' ? state.content : ''
  )
  const forceReconnect = useForceReconnect()
  const reconnect = useMemo(
    () =>
      connectionRetryAction({
        hostId: params.hostId,
        needsReconnect: state.status === 'waiting' || !read.connected,
        forceReconnect,
        reload: retry
      }),
    [read.connected, forceReconnect, params.hostId, retry, state.status]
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
      <ChatAttachmentPagedSource
        path={path}
        read={read}
        visible={visible}
        reconnect={reconnect}
        ready={read.connected}
        hostId={params.hostId}
      />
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
                icon={Copy}
                swap={{ icon: Check, shown: copied }}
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
