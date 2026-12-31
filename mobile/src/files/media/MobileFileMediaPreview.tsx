import { useLayoutEffect } from 'react'
import { Text, View } from 'react-native'
import type { MobileFilePreviewRpcSender } from '../preview/mobile-file-preview-operations'
import type { MobileTerminalArtifactPreviewSource } from '../terminal-artifacts/mobile-terminal-artifact-grant-refresh'
import type { RpcFailure } from '../../transport/rpc/rpc-wire-types'
import {
  isOfficeDocumentMime,
  mobileFileMediaIdentityKey,
  PDF_MIME_TYPE,
  type MobileFileMedia
} from './mobile-file-media'
import { HostUpdateNotice } from '../../host-update-notice/HostUpdateNotice'
import { MobileMediaPlayback } from './MobileMediaPlayback'
import { MobileDocumentPreview } from './MobileDocumentPreview'
import { MobilePanZoomImage } from './presentation/MobilePanZoomImage'
import { filePreviewStylesSheet } from '../preview/mobile-file-preview-styles'
import { MobileLoadErrorState } from '../../components/feedback/MobileStateView'
import { translate } from '../../i18n/mobile-i18n'
import { useMobileTranslation } from '../../i18n/use-mobile-translation'
import { useThemedStyles } from '../../theme/themed-styles'
import { MobileMediaDownloadProgress } from './MobileMediaDownloadProgress'
import { isSettledMediaState, useMobileFileMediaDownload } from './use-mobile-file-media-download'

export type MobilePreviewImage = { media: MobileFileMedia; image: Blob }

type Props = {
  onPreviewImage?: (preview: MobilePreviewImage | null) => void
  media: MobileFileMedia
  client: MobileFilePreviewRpcSender | null
  connected?: boolean
  title: string
  refreshTerminalArtifactSource?: (
    source: MobileTerminalArtifactPreviewSource,
    refusal: RpcFailure['error'],
    signal?: AbortSignal
  ) => Promise<MobileTerminalArtifactPreviewSource | null>
}

export function MobileFileMediaPreview(props: Props) {
  const { media } = props
  const key = mobileFileMediaIdentityKey(media)
  if (media.source !== 'terminalArtifact') {
    if (media.mimeType === PDF_MIME_TYPE) {
      return <MobileDocumentPreview key={key} media={media} kind="pdf" />
    }
    if (isOfficeDocumentMime(media.mimeType)) {
      return <MobileDocumentPreview key={key} media={media} kind="office" />
    }
  }
  return <MediaDownload key={key} {...props} />
}

function MediaDownload({
  media,
  client,
  connected = client !== null,
  title,
  onPreviewImage,
  refreshTerminalArtifactSource
}: Props) {
  const styles = useThemedStyles(filePreviewStylesSheet)
  const t = useMobileTranslation()
  const mimeType = media.mimeType
  const isImage = mimeType.startsWith('image/')
  const download = useMobileFileMediaDownload({
    media,
    client,
    connected,
    refreshTerminalArtifactSource
  })
  const { mediaKey, state, attempt, setAttempt } = download
  const image = 'uri' in state ? state.image : undefined
  useLayoutEffect(() => {
    if (image && onPreviewImage) {
      onPreviewImage({ media, image })
      return () => onPreviewImage(null)
    }
    return undefined
  }, [media, image, onPreviewImage])
  if (!isSettledMediaState(state) && (!client || (!connected && !('error' in state)))) {
    return (
      <View style={styles.state}>
        <Text style={styles.stateText}>
          {t('common.waitingForHost', 'Waiting for your computer…')}
        </Text>
      </View>
    )
  }
  if ('stream' in state) {
    return (
      <MobileMediaPlayback
        key={`stream-${mediaKey}-${attempt}`}
        stream={state.stream}
        mimeType={mimeType}
        title={title}
        onStreamFallback={download.downloadInFull}
        onStreamError={download.fail}
        onRetry={() => setAttempt((n) => n + 1)}
      />
    )
  }
  if ('uri' in state) {
    if (isImage) {
      return (
        <View style={styles.imageContainer}>
          <MobilePanZoomImage
            uri={state.uri}
            onError={() =>
              download.fail(
                translate('files.filePreviewScreen.loadFailed', 'Unable to load preview')
              )
            }
            label={t('files.filePreviewBody.imageLabel', '{{title}} image', { title })}
          />
        </View>
      )
    }
    return <MobileMediaPlayback key={state.uri} uri={state.uri} mimeType={mimeType} title={title} />
  }
  if ('hostOutdated' in state) {
    return (
      <HostUpdateNotice
        variant="screen"
        feature={t(
          'files.fileMediaPreview.needsNewerOrca',
          'Previewing media needs a newer version.'
        )}
      />
    )
  }
  if ('error' in state) {
    const error =
      state.error === 'File changed during download. Retry the preview'
        ? t('files.fileMediaPreview.changed', 'File changed during download. Retry the preview')
        : state.error
    return <MobileLoadErrorState error={error} onRetry={() => setAttempt(attempt + 1)} />
  }
  return (
    <MobileMediaDownloadProgress
      bytes={state.bytes}
      total={state.total}
      loadingLabel={t('files.fileMediaPreview.loading', 'Loading media...')}
    />
  )
}
