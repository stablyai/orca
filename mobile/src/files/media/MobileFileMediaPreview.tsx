import { useEffect, useRef, useState } from 'react'
import { ActivityIndicator, Text, View } from 'react-native'
import {
  assertRasterImagePreviewWithinLimits,
  RASTER_IMAGE_PREVIEW_HEADER_MAX_BYTES
} from '../../../../src/shared/file-preview/raster-image-preview-limits'
import { useMobileColors } from '../../theme/use-mobile-color-scheme'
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
import { downloadMobileFileMedia, type MobileMediaSink } from './mobile-file-media-download'
import {
  MobileMediaHostOutdatedError,
  MobileMediaLinkExpiredError
} from './mobile-file-media-download-errors'
import { HostUpdateNotice } from '../../host-update-notice/HostUpdateNotice'
import { createMobileMediaSink } from './mobile-media-preview-cache'
import { MobileMediaPlayback } from './MobileMediaPlayback'
import { MobileDocumentPreview } from './MobileDocumentPreview'
import { MobilePanZoomImage } from './presentation/MobilePanZoomImage'
import { filePreviewStylesSheet } from '../preview/mobile-file-preview-styles'
import { formatPreviewByteLength } from '../preview/mobile-file-preview-response'
import { MobileLoadErrorState } from '../../components/feedback/MobileStateView'
import { translate } from '../../i18n/mobile-i18n'
import { useMobileTranslation, useMobileUiLocale } from '../../i18n/use-mobile-translation'
import { useThemedStyles } from '../../theme/themed-styles'

const MOBILE_LARGE_IMAGE_MAX_BYTES = 25 * 1024 * 1024

type State =
  | { uri: string }
  | { error: string; retryable: boolean }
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
  const documentKind =
    media.mimeType === PDF_MIME_TYPE
      ? 'pdf'
      : isOfficeDocumentMime(media.mimeType)
        ? 'office'
        : null
  if (documentKind) {
    return (
      <MobileDocumentPreview
        key={key}
        media={media.source === 'terminalArtifact' ? { terminalArtifact: media.artifact } : media}
        kind={documentKind}
      />
    )
  }
  return <MediaDownload key={key} {...props} />
}

function MediaDownload({ media, client, title, refreshTerminalArtifactSource }: Props) {
  const styles = useThemedStyles(filePreviewStylesSheet)
  const colors = useMobileColors()
  const t = useMobileTranslation()
  const locale = useMobileUiLocale()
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
                  : translate('files.fileMediaPreview.loadFailed', 'Unable to load media'),
              // Only a new tap on the link mints a grant, so Retry would fail the same way.
              retryable: !(error instanceof MobileMediaLinkExpiredError)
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
    return (
      <View style={styles.state}>
        <Text style={styles.stateText}>{t('common.waitingForHost', 'Waiting for host…')}</Text>
      </View>
    )
  }
  if ('uri' in state) {
    if (isImage) {
      return (
        <View style={styles.imageContainer}>
          <MobilePanZoomImage
            uri={state.uri}
            onError={() =>
              setState({
                error: translate('files.filePreviewScreen.loadFailed', 'Unable to load preview'),
                retryable: true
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
    return (
      <MobileLoadErrorState
        error={state.error}
        onRetry={state.retryable ? () => setAttempt(attempt + 1) : null}
      />
    )
  }
  const progressPercent =
    state.total > 0 ? Math.min(100, Math.round((state.bytes / state.total) * 100)) : 0
  return (
    <View style={styles.state}>
      <ActivityIndicator color={colors.textSecondary} />
      <Text style={styles.stateText}>
        {state.total
          ? t('files.fileMediaPreview.downloading', 'Downloading {{bytes}} of {{total}}', {
              bytes: formatPreviewByteLength(state.bytes, t, locale),
              total: formatPreviewByteLength(state.total, t, locale)
            })
          : t('files.fileMediaPreview.loading', 'Loading media...')}
      </Text>
      {state.total > 0 ? (
        <View style={styles.progressTrack}>
          <View style={[styles.progressFill, { width: `${progressPercent}%` }]} />
        </View>
      ) : null}
    </View>
  )
}
