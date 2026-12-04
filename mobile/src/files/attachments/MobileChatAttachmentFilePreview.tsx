import { useEffect, useMemo, useState } from 'react'
import { ActivityIndicator, Image, Text, View } from 'react-native'
import { SafeAreaView } from 'react-native-safe-area-context'
import { ChevronLeft } from 'lucide-react-native'
import { NavBar } from '../../components/nav-bar/NavBar'
import { NavBarButton } from '../../components/nav-bar/NavBarButton'
import { MobileLoadErrorState } from '../../components/feedback/MobileStateView'
import { HostUpdateNotice } from '../../host-update-notice/HostUpdateNotice'
import { useWorkspaceRouteHandoff } from '../../navigation/workspace-route-handoff'
import { useWorkspaceClient } from '../../worktree/execution-hosts/use-workspace-client'
import { useMobileTranslation, useMobileUiLocale } from '../../i18n/use-mobile-translation'
import { useMobileColors } from '../../theme/use-mobile-color-scheme'
import { useThemedStyles } from '../../theme/themed-styles'
import { recomputeOn } from '../../hooks/recompute-on'
import { chatAttachmentPreviewStylesSheet } from '../preview/mobile-file-preview-styles'
import { formatPreviewByteLength } from '../preview/mobile-file-preview-response'
import type { MobileFilePreviewRouteParams } from '../preview/mobile-file-preview-route'
import { MobileMediaPlayback } from '../media/MobileMediaPlayback'
import { createMobileMediaSink } from '../media/mobile-media-preview-cache'
import {
  createMobileChatAttachmentReader,
  TEXT_ATTACHMENT_HOST_UPDATE_ERROR
} from './mobile-chat-attachment-read'
import { readAttachmentBase64InRanges } from '../../../../src/shared/agent-session/agent-session-attachment-paged-read'
import { AGENT_SESSION_ATTACHMENT_MAX_BYTES } from '../../../../src/shared/agent-session/agent-session-attachments'
import { attachmentTextChunkSchema } from '../../../../src/shared/attachment-text/attachment-text-source'
import { filePreviewForPath } from '../../../../src/shared/file-preview/file-preview-kind'
import {
  nativeChatAttachmentPreviewKind,
  type NativeChatAttachmentPreviewKind
} from '../../../../src/shared/native-chat/attachments/native-chat-attachment-preview-kind'
import { MobileChatAttachmentPreview } from './MobileChatAttachmentPreview'
import { chatTextAttachmentName } from '../../../../src/shared/native-chat/attachments/native-chat-text-attachment-references'
import { decodeCanonicalBase64Bytes } from '../../transport/encryption/base64-byte-codec'

type State =
  | { status: 'loading'; bytes: number; total: number }
  | { status: 'ready'; uri: string; size: number }
  | { status: 'error'; error: unknown }

/** A stored chat attachment opens in the viewer its type has: text pages through its own reader. */
export function MobileChatAttachmentRoute({ params }: { params: MobileFilePreviewRouteParams }) {
  const kind = nativeChatAttachmentPreviewKind(params.absolutePath ?? '')
  return kind === 'text' || kind === 'csv' ? (
    <MobileChatAttachmentPreview params={params} />
  ) : (
    <MobileChatAttachmentFilePreview params={params} kind={kind} />
  )
}

/** A stored attachment the page can show itself: an image, or audio and video it plays. */
function MobileChatAttachmentFilePreview({
  params,
  kind
}: {
  params: MobileFilePreviewRouteParams
  kind: NativeChatAttachmentPreviewKind
}) {
  const styles = useThemedStyles(chatAttachmentPreviewStylesSheet)
  const colors = useMobileColors()
  const t = useMobileTranslation()
  const locale = useMobileUiLocale()
  const router = useWorkspaceRouteHandoff()
  const { client, state: clientState } = useWorkspaceClient(params.hostId)
  const path = params.absolutePath ?? ''
  const name = chatTextAttachmentName(path)
  const mimeType = filePreviewForPath(path)?.mimeType ?? 'application/octet-stream'
  const viewable = kind === 'image' || kind === 'audio' || kind === 'video'
  const connectedAt = client?.getLastConnectedAt()
  const generation = client?.getGeneration?.()
  const read = useMemo(
    () =>
      recomputeOn([connectedAt, generation, clientState], () =>
        createMobileChatAttachmentReader(client)
      ),
    [client, connectedAt, generation, clientState]
  )
  const [attempt, setAttempt] = useState(0)
  const [state, setState] = useState<State>({ status: 'loading', bytes: 0, total: 0 })
  useEffect(() => {
    if (!viewable) {
      return
    }
    const controller = new AbortController()
    const sink = createMobileMediaSink(path, mimeType)
    setState({ status: 'loading', bytes: 0, total: 0 })
    let loaded = 0
    void readAttachmentBase64InRanges(
      async (request) => {
        const chunk = attachmentTextChunkSchema.parse(await read(request, controller.signal))
        if (request.length > 1) {
          loaded += chunk.bytesRead
          if (!controller.signal.aborted) {
            setState({ status: 'loading', bytes: loaded, total: chunk.size })
          }
        }
        return chunk
      },
      path,
      AGENT_SESSION_ATTACHMENT_MAX_BYTES
    )
      .then(
        (base64) => {
          if (controller.signal.aborted) {
            return
          }
          if (base64 === null) {
            throw new Error(
              t('chat.attachmentPreview.tooLarge', 'This file is too large to preview.')
            )
          }
          const bytes = decodeCanonicalBase64Bytes(base64)
          if (!bytes) {
            throw new Error('Unreadable attachment reply. Try again.')
          }
          sink.append(bytes)
          setState({ status: 'ready', uri: sink.finish(), size: loaded })
        },
        (error: unknown) => !controller.signal.aborted && setState({ status: 'error', error })
      )
      .catch((error: unknown) => !controller.signal.aborted && setState({ status: 'error', error }))
    return () => {
      controller.abort()
      sink.dispose()
    }
  }, [attempt, mimeType, path, read, t, viewable])

  const size = state.status === 'ready' ? state.size : state.status === 'loading' ? state.total : 0
  const type = (/\.([a-z0-9]{1,8})$/i.exec(name)?.[1] ?? 'file').toUpperCase()
  let body: React.ReactNode
  if (!viewable) {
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
        <MobileLoadErrorState error={state.error} onRetry={() => setAttempt(attempt + 1)} />
      )
  } else if (state.status === 'ready') {
    body =
      kind === 'image' ? (
        <View style={styles.state}>
          <Image
            source={{ uri: state.uri }}
            style={{ width: '100%', height: '100%' }}
            resizeMode="contain"
            accessibilityLabel={name}
          />
        </View>
      ) : (
        <MobileMediaPlayback key={state.uri} uri={state.uri} mimeType={mimeType} title={name} />
      )
  } else {
    body = (
      <View style={styles.state}>
        <ActivityIndicator color={colors.textSecondary} />
        <Text style={styles.stateText}>
          {state.total
            ? t('files.fileMediaPreview.downloading', 'Downloading {{bytes}} of {{total}}', {
                bytes: formatPreviewByteLength(state.bytes, t, locale),
                total: formatPreviewByteLength(state.total, t, locale)
              })
            : t('chat.attachmentPreview.loading', 'Loading attachment…')}
        </Text>
      </View>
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
