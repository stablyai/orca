import { useEffect, useRef, useState, type ComponentType } from 'react'
import { ActivityIndicator, Text, View } from 'react-native'
import { RASTER_IMAGE_PREVIEW_HEADER_MAX_BYTES } from '../../../../src/shared/file-preview/raster-image-preview-limits'
import { useMobileColors } from '../../theme/use-mobile-color-scheme'
import type { MobileFilePreviewRpcSender } from '../preview/mobile-file-preview-operations'
import { useRetryOnReadyResource } from '../preview/use-mobile-file-preview-load'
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
  type MobileMediaSink,
  type MobileMediaStat
} from './mobile-file-media-download'
import {
  openMobileFileMediaRangeSource,
  type MobileMediaRangeSource
} from './mobile-file-media-range-source'
import { HostUpdateNotice } from '../../host-update-notice/HostUpdateNotice'
import {
  assertMobileImagePreviewWithinLimits,
  createMobileMediaSink,
  lookupCachedMobileMediaUri,
  rememberCachedMobileMediaUri
} from './mobile-media-preview-cache'
import {
  isProgressiveMp4Candidate,
  prepareProgressiveMp4Stream,
  type MobileProgressiveMediaStream
} from './mobile-progressive-media-source'
import { playbackStreamClient, type MobileMediaPlaybackClient } from './mobile-media-file-stream'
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
  | { stream: MobileProgressiveMediaStream }
  | { error: string }
  // The host is too old to send media to a phone; retrying can't help.
  | { hostOutdated: true }
  | { bytes: number; total: number }
type Props = {
  media: MobileFileMedia
  client: MobileMediaPlaybackClient | null
  connected?: boolean
  title: string
  /** Replaces the browser's player for audio, which then downloads whole. */
  audioPlayer?: ComponentType<{ uri: string; title: string }>
  refreshTerminalArtifactSource?: (
    source: MobileTerminalArtifactPreviewSource,
    refusal: RpcFailure['error'],
    signal?: AbortSignal
  ) => Promise<MobileTerminalArtifactPreviewSource | null>
}

function isSettledMediaState(state: State): boolean {
  return 'uri' in state || 'stream' in state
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
  audioPlayer,
  refreshTerminalArtifactSource
}: Props) {
  const styles = useThemedStyles(filePreviewStylesSheet)
  const colors = useMobileColors()
  const t = useMobileTranslation()
  const locale = useMobileUiLocale()
  const mimeType = media.mimeType
  const isImage = mimeType.startsWith('image/')
  const AudioPlayer = mimeType.startsWith('audio/') ? audioPlayer : undefined
  const streams = !isImage && !AudioPlayer && isProgressiveMp4Candidate(mimeType)
  const mediaPath = mobileFileMediaPath(media)
  const mediaRef = useRef(media)
  const refreshRef = useRef(refreshTerminalArtifactSource)
  const clientRef = useRef(client)
  const connectedRef = useRef(connected)
  const mediaKey = mobileFileMediaIdentityKey(media)
  const [state, setState] = useState<State>({ bytes: 0, total: 0 })
  const [attempt, setAttempt] = useState(0)
  const [fullDownloadKey, setFullDownloadKey] = useState<string | null>(null)
  const fallbackSeedRef = useRef<{
    key: string
    source: MobileMediaRangeSource
    chunk0: Uint8Array
  } | null>(null)
  const forceFullDownload = fullDownloadKey === mediaKey
  useEffect(() => {
    mediaRef.current = media
    refreshRef.current = refreshTerminalArtifactSource
    clientRef.current = client
    connectedRef.current = connected
  })
  // Keep finished media across drops; retry automatically if the connection returns after an incomplete load.
  useRetryOnReadyResource(connected ? client : null, isSettledMediaState(state), () =>
    setAttempt((value) => value + 1)
  )
  useEffect(() => {
    const controller = new AbortController()
    const owned: { sink: MobileMediaSink | null; releaseCached: (() => void) | null } = {
      sink: null,
      releaseCached: null
    }
    const releaseOwned = () => {
      owned.releaseCached?.()
      owned.releaseCached = null
      owned.sink?.dispose()
      owned.sink = null
    }
    let activeStream: MobileProgressiveMediaStream | null = null
    setState({ bytes: 0, total: 0 })
    const activeClient = clientRef.current
    if (activeClient && connectedRef.current) {
      void (async () => {
        try {
          const buildTarget = () => {
            const current = mediaRef.current
            return current.source === 'terminalArtifact'
              ? { source: 'terminalArtifact' as const, artifact: current.artifact }
              : { worktreeId: current.worktreeId, relativePath: current.relativePath }
          }
          const refreshArtifact = async (
            source: MobileTerminalArtifactPreviewSource,
            refusal: RpcFailure['error'],
            refreshSignal?: AbortSignal
          ) => {
            const refreshed = refreshRef.current
              ? await refreshRef.current(source, refusal, refreshSignal)
              : null
            if (
              refreshed &&
              !refreshSignal?.aborted &&
              !controller.signal.aborted &&
              mediaRef.current.source === 'terminalArtifact'
            ) {
              mediaRef.current = { ...mediaRef.current, artifact: refreshed }
            }
            return refreshed
          }
          const completeFromRangeSource = async (
            source: MobileMediaRangeSource,
            initialChunk0?: Uint8Array
          ) => {
            owned.sink = createMobileMediaSink(mediaPath, mimeType)
            const uri = await source.downloadAll(
              owned.sink,
              controller.signal,
              (bytes, total) => setState({ bytes, total }),
              initialChunk0
            )
            if (!controller.signal.aborted) {
              setState({ uri })
            }
          }
          if (!forceFullDownload && streams) {
            const liveClient: MobileFilePreviewRpcSender = {
              sendRequest: (...args) => (clientRef.current ?? activeClient).sendRequest(...args)
            }
            const streamClient = playbackStreamClient(() => clientRef.current ?? activeClient)
            const rangeSource = await openMobileFileMediaRangeSource(
              liveClient,
              buildTarget(),
              controller.signal,
              refreshArtifact,
              streamClient
            )
            if (!controller.signal.aborted) {
              setState({ bytes: 0, total: rangeSource.size })
            }
            let chunk0: Uint8Array | undefined
            let stream: MobileProgressiveMediaStream | null = null
            if (rangeSource.size > rangeSource.chunkSize * 2) {
              try {
                chunk0 = await rangeSource.readChunk(0, rangeSource.chunkSize, controller.signal)
                if (!controller.signal.aborted) {
                  setState({ bytes: chunk0.byteLength, total: rangeSource.size })
                }
                stream = await prepareProgressiveMp4Stream({
                  fileSize: rangeSource.size,
                  chunkSize: rangeSource.chunkSize,
                  initialChunk0: chunk0,
                  readChunk: rangeSource.readChunk,
                  signal: controller.signal
                })
              } catch (probeError: unknown) {
                const msg = probeError instanceof Error ? probeError.message : ''
                if (
                  controller.signal.aborted ||
                  probeError instanceof MobileMediaHostOutdatedError ||
                  msg.includes('changed')
                ) {
                  throw probeError
                }
                // Transient probe failure: fall through to downloadAll reusing stat (and chunk 0 if read).
                stream = null
              }
            }
            if (controller.signal.aborted) {
              stream?.dispose()
              return
            }
            if (stream) {
              fallbackSeedRef.current = {
                key: mediaKey,
                source: rangeSource,
                chunk0: chunk0!
              }
              activeStream = stream
              setState({ stream })
              return
            }
            await completeFromRangeSource(rangeSource, chunk0)
            return
          }
          const seed = fallbackSeedRef.current
          fallbackSeedRef.current = null
          if (forceFullDownload && seed && seed.key === mediaKey) {
            await completeFromRangeSource(seed.source, seed.chunk0)
            return
          }
          const header: Uint8Array[] = []
          let headerBytes = 0
          const completed: { stat: MobileMediaStat | null } = { stat: null }
          const uri = await downloadMobileFileMedia(
            activeClient,
            buildTarget(),
            () => {
              owned.sink = createMobileMediaSink(mediaPath, mimeType)
              return owned.sink
            },
            controller.signal,
            (bytes, total) => setState({ bytes, total }),
            {
              reuseCached: (stat) => {
                const hit = lookupCachedMobileMediaUri(activeClient, mediaKey, stat)
                if (!hit) {
                  return null
                }
                owned.releaseCached = hit.release
                return hit.uri
              },
              onCompletedStat: (stat) => {
                completed.stat = stat
              },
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
                      assertMobileImagePreviewWithinLimits(header, headerBytes, mimeType)
                    }
                  }
                : {}),
              refreshTerminalArtifactSource: refreshArtifact
            }
          )
          if (!controller.signal.aborted && !owned.releaseCached && completed.stat) {
            const stored = rememberCachedMobileMediaUri(activeClient, mediaKey, completed.stat, uri)
            if (stored) {
              owned.releaseCached = stored.release
              owned.sink = null
            }
          }
          if (controller.signal.aborted) {
            releaseOwned()
            return
          }
          setState({ uri })
        } catch (error) {
          releaseOwned()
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
      activeStream?.dispose()
      releaseOwned()
    }
  }, [forceFullDownload, mediaKey, mediaPath, mimeType, isImage, streams, attempt])
  if (!isSettledMediaState(state) && (!client || (!connected && !('error' in state)))) {
    return (
      <View style={styles.state}>
        <Text style={styles.stateText}>{t('common.waitingForHost', 'Waiting for host…')}</Text>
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
        onStreamFallback={() => setFullDownloadKey(mediaKey)}
        onStreamError={(error) => setState({ error })}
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
              setState({
                error: translate('files.filePreviewScreen.loadFailed', 'Unable to load preview')
              })
            }
            label={t('files.filePreviewBody.imageLabel', '{{title}} image', { title })}
          />
        </View>
      )
    }
    if (AudioPlayer) {
      return <AudioPlayer key={state.uri} uri={state.uri} title={title} />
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
