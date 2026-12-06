import { useEffect, useRef, useState } from 'react'
import { View } from '../../ui/primitives'
import {
  assertRasterImagePreviewWithinLimits,
  RASTER_IMAGE_PREVIEW_HEADER_MAX_BYTES
} from '../../../../src/shared/file-preview/raster-image-preview-limits'
import type { MobileFilePreviewRpcSender } from '../preview/mobile-file-preview-operations'
import type { MobileTerminalArtifactPreviewSource } from '../terminal-artifacts/mobile-terminal-artifact-grant-refresh'
import type { RpcFailure } from '../../transport/rpc/rpc-wire-types'
import {
  isOfficeDocumentMime,
  mobileFileMediaIdentityKey,
  mobileFileMediaPath,
  PDF_MIME_TYPE,
  type MobileFileMedia
} from './mobile-file-media'
import {
  downloadMobileFileMedia,
  MobileMediaHostOutdatedError,
  type MobileMediaSink
} from './mobile-file-media-download'
import { HostUpdateNotice } from '../../host-update-notice/HostUpdateNotice'
import { createMobileMediaSink } from './mobile-media-preview-cache'
import { MobileMediaPlayback } from './MobileMediaPlayback'
import { MobileDocumentPreview } from './MobileDocumentPreview'
import { MobilePanZoomImage } from './presentation/MobilePanZoomImage'
import { MobileLoadErrorState } from '../../components/feedback/MobileStateView'
import { translate } from '../../i18n/mobile-i18n'
import { useMobileTranslation } from '../../i18n/use-mobile-translation'
import { MobileMediaDownloadProgress, MobileMediaMessage } from './MobileMediaStates'

const MOBILE_LARGE_IMAGE_MAX_BYTES = 25 * 1024 * 1024

type State =
  | { uri: string }
  | { error: string }
  // The host is too old to send media to a phone; retrying can't help.
  | { hostOutdated: true }
  | { bytes: number; total: number }
type Props = {
  media: MobileFileMedia
  client: MobileFilePreviewRpcSender | null
  title: string
  refreshTerminalArtifactSource?: (
    source: MobileTerminalArtifactPreviewSource,
    refusal: RpcFailure['error']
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

function MediaDownload({ media, client, title, refreshTerminalArtifactSource }: Props) {
  const t = useMobileTranslation()
  const mimeType = media.mimeType
  const isImage = mimeType.startsWith('image/')
  const mediaPath = mobileFileMediaPath(media)
  const mediaRef = useRef(media)
  const refreshRef = useRef(refreshTerminalArtifactSource)
  useEffect(() => {
    mediaRef.current = media
    refreshRef.current = refreshTerminalArtifactSource
  })
  const mediaKey = mobileFileMediaIdentityKey(media)
  const [state, setState] = useState<State>({ bytes: 0, total: 0 })
  const [attempt, setAttempt] = useState(0)
  useEffect(() => {
    const controller = new AbortController()
    let sink: MobileMediaSink | null = null
    setState({ bytes: 0, total: 0 })
    if (client) {
      void (async () => {
        try {
          const activeMedia = mediaRef.current
          sink = createMobileMediaSink(mediaPath, mimeType)
          const header: Uint8Array[] = []
          let headerBytes = 0
          const target =
            activeMedia.source === 'terminalArtifact'
              ? { source: 'terminalArtifact' as const, artifact: activeMedia.artifact }
              : { worktreeId: activeMedia.worktreeId, relativePath: activeMedia.relativePath }
          const uri = await downloadMobileFileMedia(
            client,
            target,
            sink,
            controller.signal,
            (bytes, total) => setState({ bytes, total }),
            {
              ...(isImage
                ? {
                    maxBytes: MOBILE_LARGE_IMAGE_MAX_BYTES,
                    emptyMessage: translate(
                      'files.filePreviewScreen.loadFailed',
                      'Unable to load preview'
                    ),
                    onChunk: (bytes) => {
                      if (headerBytes < RASTER_IMAGE_PREVIEW_HEADER_MAX_BYTES) {
                        header.push(bytes)
                        headerBytes += bytes.length
                      }
                    },
                    beforeFinish: () => {
                      const joined = new Uint8Array(headerBytes)
                      let at = 0
                      for (const bytes of header) {
                        joined.set(bytes, at)
                        at += bytes.length
                      }
                      assertRasterImagePreviewWithinLimits(joined, mimeType)
                    }
                  }
                : {}),
              refreshTerminalArtifactSource: async (source, refusal) => {
                const refreshed = refreshRef.current
                  ? await refreshRef.current(source, refusal)
                  : null
                if (refreshed && mediaRef.current.source === 'terminalArtifact') {
                  mediaRef.current = { ...mediaRef.current, artifact: refreshed }
                }
                return refreshed
              }
            }
          )
          if (!controller.signal.aborted) {
            setState({ uri })
          }
        } catch (error) {
          if (!controller.signal.aborted && error instanceof MobileMediaHostOutdatedError) {
            setState({ hostOutdated: true })
          } else if (!controller.signal.aborted) {
            setState({
              error:
                error instanceof Error
                  ? error.message
                  : translate('files.fileMediaPreview.loadFailed', 'Unable to load media')
            })
          }
        }
      })()
    }
    return () => {
      controller.abort()
      sink?.dispose()
    }
  }, [client, mediaKey, mediaPath, mimeType, isImage, attempt])
  if (!client) {
    return <MobileMediaMessage text={t('common.waitingForHost', 'Waiting for host…')} />
  }
  if ('uri' in state) {
    if (isImage) {
      return (
        <View className="flex-1 bg-background">
          <MobilePanZoomImage
            uri={state.uri}
            onError={() =>
              setState({
                error: translate('files.filePreviewScreen.loadFailed', 'Unable to load preview')
              })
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
    return <MobileLoadErrorState error={state.error} onRetry={() => setAttempt(attempt + 1)} />
  }
  return (
    <MobileMediaDownloadProgress
      bytes={state.bytes}
      total={state.total}
      loadingLabel={t('files.fileMediaPreview.loading', 'Loading media...')}
    />
  )
}
