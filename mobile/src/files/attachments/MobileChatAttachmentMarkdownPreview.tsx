import { useEffect, useMemo, useState } from 'react'
import { ScrollView } from 'react-native'
import { SafeAreaView, useSafeAreaInsets } from 'react-native-safe-area-context'
import { ChevronLeft } from 'lucide-react-native'
import { NavBar } from '../../components/nav-bar/NavBar'
import { NavBarButton } from '../../components/nav-bar/NavBarButton'
import { MobileMarkdown } from '../../components/markdown/MobileMarkdown'
import { MOBILE_MARKDOWN_DOCUMENT_SCALE } from '../../components/markdown/mobile-markdown-styles'
import { MobileLoadErrorState, MobileStateView } from '../../components/feedback/MobileStateView'
import { TransientToast, useTransientToast } from '../../components/feedback/TransientToast'
import { HostUpdateNotice } from '../../host-update-notice/HostUpdateNotice'
import { useWorkspaceRouteHandoff } from '../../navigation/workspace-route-handoff'
import { useWorkspaceClient } from '../../worktree/execution-hosts/use-workspace-client'
import { useMobileTranslation } from '../../i18n/use-mobile-translation'
import { useThemedStyles } from '../../theme/themed-styles'
import { chatTextAttachmentName } from '../../../../src/shared/native-chat/attachments/native-chat-text-attachment-references'
import {
  attachmentBase64Ranges,
  AttachmentOverSizeLimitError
} from '../../../../src/shared/agent-session/agent-session-attachment-paged-read'
import { decodeCanonicalBase64Bytes } from '../../transport/encryption/base64-byte-codec'
import { useMobileMarkdownFileLinkOpener } from '../markdown/use-mobile-markdown-file-link-opener'
import { filePreviewStylesSheet } from '../preview/mobile-file-preview-styles'
import type { MobileFilePreviewRouteParams } from '../preview/mobile-file-preview-route'
import {
  createMobileChatAttachmentReader,
  TEXT_ATTACHMENT_HOST_UPDATE_ERROR
} from './mobile-chat-attachment-read'
import { recomputeOn } from '../../hooks/recompute-on'

/** The reader's own wording when the host connection changes mid-read; it needs a locale. */
const CONNECTION_CHANGED = 'Connection changed. Retry to reopen the attachment.'

/** A document past this size is too heavy to parse on a phone, so it is not previewed. */
const MARKDOWN_ATTACHMENT_MAX_BYTES = 2 * 1024 * 1024

type State =
  | { status: 'loading' }
  | { status: 'ready'; content: string }
  | { status: 'error'; message: string }

// A chat attachment holding Markdown renders as prose, not as the text attachment's raw source, so
// its file links tap through the same host-resolved opener the file preview screen uses.
export function MobileChatAttachmentMarkdownPreview({
  params
}: {
  params: MobileFilePreviewRouteParams
}) {
  const styles = useThemedStyles(filePreviewStylesSheet)
  const t = useMobileTranslation()
  const router = useWorkspaceRouteHandoff()
  const { client, state: clientState } = useWorkspaceClient(params.hostId)
  const path = params.absolutePath ?? ''
  const name = chatTextAttachmentName(path)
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
  const [attempt, setAttempt] = useState(0)
  const [state, setState] = useState<State>({ status: 'loading' })
  useEffect(() => {
    const controller = new AbortController()
    setState({ status: 'loading' })
    void (async () => {
      // Markdown preview needs the whole document, so it reads it in one pass under its own cap.
      const chunks: Uint8Array[] = []
      let size = 0
      for await (const range of attachmentBase64Ranges(
        (request) => read(request, controller.signal),
        path,
        MARKDOWN_ATTACHMENT_MAX_BYTES
      )) {
        const bytes = decodeCanonicalBase64Bytes(range.base64)
        if (!bytes) {
          throw new Error(
            t('chat.attachmentPreview.unreadable', 'Unreadable attachment reply. Try again.')
          )
        }
        chunks.push(bytes)
        size = range.size
      }
      const joined = new Uint8Array(size)
      let at = 0
      for (const bytes of chunks) {
        joined.set(bytes, at)
        at += bytes.length
      }
      const content = new TextDecoder('utf-8', { fatal: true }).decode(joined)
      if (content.includes('\0')) {
        throw new Error(t('chat.attachmentPreview.notText', 'This file is not text.'))
      }
      return content
    })().then(
      (content) => !controller.signal.aborted && setState({ status: 'ready', content }),
      (error: unknown) =>
        !controller.signal.aborted &&
        setState({
          status: 'error',
          message:
            error instanceof AttachmentOverSizeLimitError
              ? t('chat.attachmentPreview.tooLarge', 'This file is too large to preview.')
              : error instanceof Error && error.message === TEXT_ATTACHMENT_HOST_UPDATE_ERROR
                ? error.message
                : error instanceof Error && error.message === CONNECTION_CHANGED
                  ? t(
                      'chat.textAttachmentPreview.connectionChanged',
                      'Connection changed. Retry to reopen the attachment.'
                    )
                  : error instanceof Error
                    ? error.message
                    : t('files.filePreviewScreen.loadFailed', 'Unable to load preview')
        })
    )
    return () => {
      controller.abort()
    }
  }, [attempt, path, read, t])
  // No worktree backs a chat attachment; the opener resolves every link on the host instead.
  const openFile = useMobileMarkdownFileLinkOpener({
    client,
    linkParams: {
      hostId: params.hostId,
      worktreeId: params.worktreeId ?? '',
      source: 'chatAttachment',
      absolutePath: path
    },
    pushPreviewRoute: router.push,
    onOpenFailed: (message) => {
      showToast(message)
    }
  })
  const retry = () => setAttempt(attempt + 1)
  return (
    <SafeAreaView edges={['bottom']} style={styles.container}>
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
        />
      </SafeAreaView>
      {state.status === 'loading' ? (
        <MobileStateView
          loading
          title={t('chat.attachmentPreview.loading', 'Loading attachment…')}
        />
      ) : state.status === 'error' ? (
        state.message === TEXT_ATTACHMENT_HOST_UPDATE_ERROR ? (
          <HostUpdateNotice
            variant="screen"
            hostId={params.hostId}
            feature={t(
              'chat.attachmentPreview.hostUpdateFeature',
              'Attachment previews need a newer version.'
            )}
          />
        ) : (
          <MobileLoadErrorState error={state.message} onRetry={retry} />
        )
      ) : (
        <ScrollView style={styles.scroll} contentContainerStyle={styles.markdownContent}>
          <MobileMarkdown
            content={state.content}
            textScale={MOBILE_MARKDOWN_DOCUMENT_SCALE}
            onOpenFile={openFile}
          />
        </ScrollView>
      )}
      <TransientToast message={toast} bottomInset={insets.bottom} />
    </SafeAreaView>
  )
}
