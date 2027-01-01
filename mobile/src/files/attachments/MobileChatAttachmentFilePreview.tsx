import { Text, View } from 'react-native'
import { SafeAreaView } from 'react-native-safe-area-context'
import { ChevronLeft } from 'lucide-react-native'
import { NavBar } from '../../components/nav-bar/NavBar'
import { NavBarButton } from '../../components/nav-bar/NavBarButton'
import { MobileLoadErrorState } from '../../components/feedback/MobileStateView'
import { HostUpdateNotice } from '../../host-update-notice/HostUpdateNotice'
import { formatAttachmentPreviewError } from './MobileChatAttachmentPreview'
import { useWorkspaceRouteHandoff } from '../../navigation/workspace-route-handoff'
import { useWorkspaceClient } from '../../worktree/execution-hosts/use-workspace-client'
import { useMobileTranslation, useMobileUiLocale } from '../../i18n/use-mobile-translation'
import { useThemedStyles } from '../../theme/themed-styles'
import { chatAttachmentPreviewStylesSheet } from '../preview/mobile-file-preview-styles'
import { formatPreviewByteLength } from '../preview/mobile-file-preview-response'
import type { MobileFilePreviewRouteParams } from '../preview/mobile-file-preview-route'
import { MobileMediaPlayback } from '../media/MobileMediaPlayback'
import { MobileDocumentPreview } from '../media/MobileDocumentPreview'
import { MobilePanZoomImage } from '../media/presentation/MobilePanZoomImage'
import { isOfficeDocumentMime, mobileFileMediaMime } from '../media/mobile-file-media'
import {
  TEXT_ATTACHMENT_HOST_UPDATE_ERROR,
  useMobileChatAttachmentReader
} from './mobile-chat-attachment-read'
import { AttachmentOverSizeLimitError } from '../../../../src/shared/agent-session/agent-session-attachment-paged-read'
import { filePreviewForPath } from '../../../../src/shared/file-preview/file-preview-kind'
import type { NativeChatAttachmentPreviewKind } from '../../../../src/shared/native-chat/attachments/native-chat-attachment-preview-kind'
import { chatTextAttachmentName } from '../../../../src/shared/native-chat/attachments/native-chat-text-attachment-references'
import { MobileMediaDownloadProgress } from '../media/MobileMediaDownloadProgress'
import {
  isPhoneViewableAttachment,
  useMobileChatAttachmentDownload
} from './use-mobile-chat-attachment-download'

export function MobileChatAttachmentFilePreview({
  params,
  kind
}: {
  params: MobileFilePreviewRouteParams
  kind: NativeChatAttachmentPreviewKind
}) {
  const styles = useThemedStyles(chatAttachmentPreviewStylesSheet)
  const t = useMobileTranslation()
  const locale = useMobileUiLocale()
  const router = useWorkspaceRouteHandoff()
  const { client, state: clientState } = useWorkspaceClient(params.hostId)
  const path = params.absolutePath ?? ''
  const name = chatTextAttachmentName(path)
  const mimeType = filePreviewForPath(path)?.mimeType ?? 'application/octet-stream'
  const viewable = isPhoneViewableAttachment(kind)
  const read = useMobileChatAttachmentReader(client, clientState)
  const ready = client !== null && clientState === 'connected'
  const { state, attempt, setAttempt, fail, downloadInFull } = useMobileChatAttachmentDownload({
    read,
    ready,
    path,
    kind,
    mimeType
  })

  const size = state.status === 'ready' ? state.size : state.status === 'loading' ? state.total : 0
  const type = (/\.([a-z0-9]{1,8})$/i.exec(name)?.[1] ?? 'file').toUpperCase()
  // PDFs and Office files open in the phone's own viewer, which the shell downloads them for.
  const documentKind =
    kind === 'pdf' ? 'pdf' : isOfficeDocumentMime(mobileFileMediaMime(path) ?? '') ? 'office' : null
  let body: React.ReactNode
  if (documentKind) {
    body = <MobileDocumentPreview media={{ attachmentPath: path }} kind={documentKind} />
  } else if (!viewable) {
    body = (
      <View style={styles.state}>
        <Text style={styles.stateText}>
          {t(
            'chat.attachmentPreview.openOnComputer',
            "This file type can't be previewed on the phone. Open {{name}} on your computer.",
            { name }
          )}
        </Text>
      </View>
    )
  } else if (state.status === 'error') {
    body =
      state.error instanceof Error && state.error.message === TEXT_ATTACHMENT_HOST_UPDATE_ERROR ? (
        <HostUpdateNotice
          variant="screen"
          hostId={params.hostId}
          feature={t(
            'chat.attachmentPreview.hostUpdateFeature',
            'Attachment previews need a newer version.'
          )}
        />
      ) : (
        <MobileLoadErrorState
          error={
            state.error instanceof AttachmentOverSizeLimitError
              ? t('chat.attachmentPreview.tooLarge', 'This file is too large to preview.')
              : state.error instanceof Error
                ? formatAttachmentPreviewError(state.error.message, t)
                : state.error
          }
          onRetry={() => setAttempt(attempt + 1)}
        />
      )
  } else if (state.status === 'ready') {
    body =
      kind === 'image' && state.uri ? (
        <View style={styles.imageContainer}>
          <MobilePanZoomImage
            uri={state.uri}
            onError={() =>
              fail(new Error(t('files.filePreviewScreen.loadFailed', 'Unable to load preview')))
            }
            label={name}
          />
        </View>
      ) : (
        <MobileMediaPlayback
          key={state.uri ?? `stream-${attempt}`}
          uri={state.uri}
          stream={state.stream}
          mimeType={mimeType}
          title={name}
          onStreamFallback={downloadInFull}
          onStreamError={(message) => fail(new Error(message))}
          onRetry={() => setAttempt((n) => n + 1)}
        />
      )
  } else if (!ready) {
    body = (
      <View style={styles.state}>
        <Text style={styles.stateText}>
          {t('common.waitingForHost', 'Waiting for your computer…')}
        </Text>
      </View>
    )
  } else {
    body = (
      <MobileMediaDownloadProgress
        bytes={state.bytes}
        total={state.total}
        loadingLabel={t('chat.attachmentPreview.loading', 'Loading attachment…')}
      />
    )
  }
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
          subtitle={size > 0 ? `${type} · ${formatPreviewByteLength(size, t, locale)}` : type}
        />
      </SafeAreaView>
      {body}
    </SafeAreaView>
  )
}
