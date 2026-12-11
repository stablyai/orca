import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { ActivityIndicator, Text, View } from 'react-native'
import {
  assertRasterImagePreviewWithinLimits,
  RASTER_IMAGE_PREVIEW_HEADER_MAX_BYTES
} from '../../../../src/shared/file-preview/raster-image-preview-limits'
import { useMobileColors } from '../../theme/use-mobile-color-scheme'
import type { MobileFilePreviewRpcSender } from '../preview/mobile-file-preview-operations'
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
  type MobileMediaDownloadOptions,
  type MobileMediaSink
} from './mobile-file-media-download'
import { HostUpdateNotice } from '../../host-update-notice/HostUpdateNotice'
import { createMobileMediaSink } from './mobile-media-preview-cache'
import { MobileMediaPlayback } from './MobileMediaPlayback'
import { MobileProgressiveVideo } from './MobileProgressiveVideo'
import { canStreamMobileVideo } from './mobile-progressive-video'
import { openFileVideoSource } from './mobile-video-source'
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
  | { error: string }
  // The host is too old to send media to a phone; retrying can't help.
  | { hostOutdated: true }
  | { bytes: number; total: number }
type Props = {
  media: MobileFileMedia
  client: MobileFilePreviewRpcSender | null
  title: string
  refreshTerminalArtifactSource?: MobileMediaDownloadOptions['refreshTerminalArtifactSource']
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
  return <MediaPreview key={key} {...props} />
}

function MediaPreview({ media, client, title, refreshTerminalArtifactSource }: Props) {
  const styles = useThemedStyles(filePreviewStylesSheet)
  const colors = useMobileColors()
  const t = useMobileTranslation()
  const locale = useMobileUiLocale()
  const mimeType = media.mimeType
  const isImage = mimeType.startsWith('image/')
  const mediaPath = mobileFileMediaPath(media)
  const mediaRef = useRef(media)
  const refreshRef = useRef(refreshTerminalArtifactSource)
  const [fallback, setFallback] = useState(false)
  const onFallback = useCallback(() => setFallback(true), [])
  const refreshArtifact = useCallback<NonNullable<Props['refreshTerminalArtifactSource']>>(
    async (source, refusal, signal, requestOptions) => {
      const refreshed = await refreshRef.current?.(source, refusal, signal, requestOptions)
      signal.throwIfAborted()
      requestOptions?.beforeSend?.()
      if (refreshed && mediaRef.current.source === 'terminalArtifact') {
        mediaRef.current = { ...mediaRef.current, artifact: refreshed }
      }
      return refreshed ?? null
    },
    []
  )
  const openVideo = useCallback(
    (signal: AbortSignal) => {
      if (!client) {
        throw new Error(translate('files.fileMediaPreview.loadFailed', 'Unable to load media'))
      }
      return openFileVideoSource(client, mediaRef.current, signal, refreshArtifact)
    },
    [client, refreshArtifact]
  )
  const progressive = !fallback && canStreamMobileVideo(mimeType)
  useLayoutEffect(() => {
    mediaRef.current = media
  }, [media])
  useEffect(() => {
    refreshRef.current = refreshTerminalArtifactSource
  }, [refreshTerminalArtifactSource])
  const mediaKey = mobileFileMediaIdentityKey(media)
  const [state, setState] = useState<State>({ bytes: 0, total: 0 })
  const [attempt, setAttempt] = useState(0)
  useEffect(() => {
    const controller = new AbortController()
    let sink: MobileMediaSink | null = null
    setState({ bytes: 0, total: 0 })
    if (client && !progressive) {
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
              refreshTerminalArtifactSource: refreshArtifact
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
  }, [client, mediaKey, mediaPath, mimeType, isImage, attempt, progressive, refreshArtifact])
  if (!client) {
    return (
      <View style={styles.state}>
        <Text style={styles.stateText}>{t('common.waitingForHost', 'Waiting for host…')}</Text>
      </View>
    )
  }
  if (progressive) {
    return <MobileProgressiveVideo title={title} open={openVideo} onFallback={onFallback} />
  }
  if ('uri' in state) {
    if (isImage) {
      return (
        <View style={styles.imageContainer}>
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
