import { useEffect, useMemo, useRef, useState } from 'react'
import { ActivityIndicator, Text, View } from 'react-native'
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
import { useHeldWhile } from '../../hooks/use-held-while'
import { chatAttachmentPreviewStylesSheet } from '../preview/mobile-file-preview-styles'
import { formatPreviewByteLength } from '../preview/mobile-file-preview-response'
import type { MobileFilePreviewRouteParams } from '../preview/mobile-file-preview-route'
import { MobileMediaPlayback } from '../media/MobileMediaPlayback'
import { MobileDocumentPreview } from '../media/MobileDocumentPreview'
import { MobilePanZoomImage } from '../media/presentation/MobilePanZoomImage'
import { isOfficeDocumentMime, mobileFileMediaMime } from '../media/mobile-file-media'
import { createMobileMediaSink } from '../media/mobile-media-preview-cache'
import {
  isProgressiveMp4Candidate,
  prepareProgressiveMp4Stream,
  type MobileProgressiveMediaStream
} from '../media/mobile-progressive-media-source'
import {
  createMobileChatAttachmentReader,
  TEXT_ATTACHMENT_HOST_UPDATE_ERROR
} from './mobile-chat-attachment-read'
import {
  attachmentBase64Ranges,
  AttachmentOverSizeLimitError
} from '../../../../src/shared/agent-session/agent-session-attachment-paged-read'
import { attachmentTextChunkSchema } from '../../../../src/shared/attachment-text/attachment-text-source'
import { MAX_FILE_RANGE_READ_BYTES } from '../../../../src/shared/file-content/file-range-read'
import {
  assertRasterImagePreviewWithinLimits,
  RASTER_IMAGE_PREVIEW_HEADER_MAX_BYTES
} from '../../../../src/shared/file-preview/raster-image-preview-limits'
import { AGENT_SESSION_ATTACHMENT_MAX_BYTES } from '../../../../src/shared/agent-session/agent-session-attachments'
import {
  filePreviewForPath,
  isRasterImagePath
} from '../../../../src/shared/file-preview/file-preview-kind'
import type { NativeChatAttachmentPreviewKind } from '../../../../src/shared/native-chat/attachments/native-chat-attachment-preview-kind'
import { MobileChatAttachmentPreview } from './MobileChatAttachmentPreview'
import { MobileChatAttachmentDocumentPreview } from './MobileChatAttachmentDocumentPreview'
import { mobileChatAttachmentPreviewKind } from './mobile-chat-attachment-document-read'
import { chatTextAttachmentName } from '../../../../src/shared/native-chat/attachments/native-chat-text-attachment-references'
import { decodeCanonicalBase64Bytes } from '../../transport/encryption/base64-byte-codec'

const ATTACHMENT_RANGE_CHUNK_BYTES = Math.floor(MAX_FILE_RANGE_READ_BYTES / 3) * 3

type State =
  | { status: 'loading'; bytes: number; total: number }
  | { status: 'ready'; uri?: string; stream?: MobileProgressiveMediaStream; size: number }
  | { status: 'error'; error: unknown }

export function MobileChatAttachmentRoute({ params }: { params: MobileFilePreviewRouteParams }) {
  const path = params.absolutePath ?? ''
  const kind = mobileChatAttachmentPreviewKind(path)
  if (kind === 'markdown' || kind === 'html') {
    return <MobileChatAttachmentDocumentPreview params={params} kind={kind} />
  }
  // React Native's Image draws no SVG, so its markup reads as text; an image whose size can't be
  // checked before decoding (AVIF) gets the no-preview state.
  return kind === 'text' ||
    kind === 'csv' ||
    filePreviewForPath(path)?.mimeType === 'image/svg+xml' ? (
    <MobileChatAttachmentPreview params={params} />
  ) : (
    <MobileChatAttachmentFilePreview
      params={params}
      kind={kind === 'image' && !isRasterImagePath(path) ? 'none' : kind}
    />
  )
}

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
  const liveRead = useMemo(
    () =>
      recomputeOn([connectedAt, generation, clientState], () =>
        createMobileChatAttachmentReader(client)
      ),
    [client, connectedAt, generation, clientState]
  )
  const [attempt, setAttempt] = useState(0)
  const [fullDownloadPath, setFullDownloadPath] = useState<string | null>(null)
  const fallbackSeedRef = useRef<{
    path: string
    read: typeof liveRead
    size: number
    snapshot: string
    firstBytes: Uint8Array
  } | null>(null)
  const forceFullDownload = fullDownloadPath === path
  const [state, setState] = useState<State>({ status: 'loading', bytes: 0, total: 0 })
  // Each connection gets a new reader; a downloaded attachment keeps its bytes, a stream restarts.
  const read = useHeldWhile(liveRead, state.status === 'ready' && state.uri !== undefined)
  useEffect(() => {
    if (!viewable) {
      return
    }
    const controller = new AbortController()
    const sink = createMobileMediaSink(path, mimeType)
    let activeStream: MobileProgressiveMediaStream | null = null
    setState({ status: 'loading', bytes: 0, total: 0 })
    void (async () => {
      const ATTACHMENT_CHANGED_ERROR = 'Attachment changed while it was loading.'
      const readSnapshotChunk = async (
        snapshot: string,
        offset: number,
        length: number,
        signal: AbortSignal
      ): Promise<Uint8Array> => {
        const reply = attachmentTextChunkSchema.parse(
          await read({ path, offset, length, expectedSnapshot: snapshot }, signal)
        )
        const bytes = decodeCanonicalBase64Bytes(reply.contentBase64)
        if (
          reply.snapshot !== snapshot ||
          !bytes ||
          bytes.byteLength !== reply.bytesRead ||
          reply.bytesRead !== length
        ) {
          throw new Error(ATTACHMENT_CHANGED_ERROR)
        }
        return bytes
      }
      const finishFromSnapshot = async (
        snapshot: string,
        totalSize: number,
        initialBytes: Uint8Array
      ): Promise<{ uri: string; size: number } | null> => {
        sink.append(initialBytes)
        let offset = initialBytes.byteLength
        if (!controller.signal.aborted) {
          setState({ status: 'loading', bytes: offset, total: totalSize })
        }
        while (offset < totalSize) {
          controller.signal.throwIfAborted()
          const length = Math.min(ATTACHMENT_RANGE_CHUNK_BYTES, totalSize - offset)
          const bytes = await readSnapshotChunk(snapshot, offset, length, controller.signal)
          sink.append(bytes)
          offset += bytes.byteLength
          if (!controller.signal.aborted) {
            setState({ status: 'loading', bytes: offset, total: totalSize })
          }
        }
        return controller.signal.aborted ? null : { uri: sink.finish(), size: totalSize }
      }
      const savedSeed = fallbackSeedRef.current
      fallbackSeedRef.current = null
      if (forceFullDownload && savedSeed && savedSeed.path === path && savedSeed.read === read) {
        return finishFromSnapshot(savedSeed.snapshot, savedSeed.size, savedSeed.firstBytes)
      }
      if (
        !forceFullDownload &&
        (kind === 'video' || kind === 'audio') &&
        isProgressiveMp4Candidate(mimeType)
      ) {
        let firstRead: { snapshot: string; size: number; firstBytes: Uint8Array } | null = null
        let stream: MobileProgressiveMediaStream | null = null
        try {
          // First read learns size + snapshot and fetches chunk 0 in one round trip (no 1-byte probe).
          const first = attachmentTextChunkSchema.parse(
            await read({ path, offset: 0, length: ATTACHMENT_RANGE_CHUNK_BYTES }, controller.signal)
          )
          if (first.size > AGENT_SESSION_ATTACHMENT_MAX_BYTES) {
            throw new AttachmentOverSizeLimitError()
          }
          const firstBytes = decodeCanonicalBase64Bytes(first.contentBase64)
          const expectedFirstBytes = Math.min(ATTACHMENT_RANGE_CHUNK_BYTES, first.size)
          if (
            !firstBytes ||
            firstBytes.byteLength !== first.bytesRead ||
            first.bytesRead !== expectedFirstBytes ||
            first.eof !== (first.bytesRead === first.size)
          ) {
            throw new Error('Unreadable attachment reply. Try again.')
          }
          if (controller.signal.aborted) {
            return null
          }
          if (first.eof) {
            sink.append(firstBytes)
            return { uri: sink.finish(), size: first.size }
          }
          firstRead = { snapshot: first.snapshot, size: first.size, firstBytes }
          setState({ status: 'loading', bytes: first.bytesRead, total: first.size })
          stream = await prepareProgressiveMp4Stream({
            fileSize: first.size,
            chunkSize: ATTACHMENT_RANGE_CHUNK_BYTES,
            initialChunk0: firstBytes,
            signal: controller.signal,
            readChunk: (offset, length, signal) =>
              readSnapshotChunk(first.snapshot, offset, length, signal)
          })
        } catch (probeError: unknown) {
          const msg = probeError instanceof Error ? probeError.message : ''
          if (
            controller.signal.aborted ||
            probeError instanceof AttachmentOverSizeLimitError ||
            msg === TEXT_ATTACHMENT_HOST_UPDATE_ERROR ||
            (firstRead !== null && msg === ATTACHMENT_CHANGED_ERROR)
          ) {
            throw probeError
          }
          stream = null
        }
        if (controller.signal.aborted) {
          stream?.dispose()
          return null
        }
        if (stream && firstRead) {
          fallbackSeedRef.current = { path, read, ...firstRead }
          activeStream = stream
          return { stream, size: firstRead.size }
        }
        if (firstRead) {
          return finishFromSnapshot(firstRead.snapshot, firstRead.size, firstRead.firstBytes)
        }
      }
      // An image's dimensions sit in its first bytes; only those are kept to check them.
      const header: Uint8Array[] = []
      let headerBytes = 0
      let size = 0
      // Each range is decoded and handed on as it arrives; no whole-file base64 is ever held.
      for await (const range of attachmentBase64Ranges(
        (request) => read(request, controller.signal),
        path,
        AGENT_SESSION_ATTACHMENT_MAX_BYTES,
        { concurrency: 2, slowRangeMs: 4_000 }
      )) {
        const bytes = decodeCanonicalBase64Bytes(range.base64)
        if (!bytes) {
          throw new Error('Unreadable attachment reply. Try again.')
        }
        sink.append(bytes)
        if (kind === 'image' && headerBytes < RASTER_IMAGE_PREVIEW_HEADER_MAX_BYTES) {
          header.push(bytes)
          headerBytes += bytes.length
        }
        size = range.size
        if (!controller.signal.aborted) {
          setState({ status: 'loading', bytes: range.offset, total: range.size })
        }
      }
      // The header must pass the preview pixel limit before the phone decodes the image.
      if (kind === 'image') {
        const joined = new Uint8Array(headerBytes)
        let at = 0
        for (const bytes of header) {
          joined.set(bytes, at)
          at += bytes.length
        }
        assertRasterImagePreviewWithinLimits(joined, mimeType)
      }
      if (controller.signal.aborted) {
        return null
      }
      return { uri: sink.finish(), size }
    })().then(
      (ready) => ready && !controller.signal.aborted && setState({ status: 'ready', ...ready }),
      (error: unknown) => {
        if (!controller.signal.aborted) {
          setState({ status: 'error', error })
          // Releases the waiter of a range still in flight.
          controller.abort()
        }
        // Releases the collected bytes, also when the load was already aborted.
        sink.dispose()
      }
    )
    return () => {
      controller.abort()
      activeStream?.dispose()
      sink.dispose()
    }
  }, [attempt, forceFullDownload, kind, mimeType, path, read, viewable])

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
              ? new Error(
                  t('chat.attachmentPreview.tooLarge', 'This file is too large to preview.')
                )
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
              setState({
                status: 'error',
                error: new Error(t('files.filePreviewScreen.loadFailed', 'Unable to load preview'))
              })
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
          onStreamFallback={() => setFullDownloadPath(path)}
          onRetry={() => setAttempt((n) => n + 1)}
        />
      )
  } else {
    const progressPercent =
      state.total > 0 ? Math.min(100, Math.round((state.bytes / state.total) * 100)) : 0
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
        {state.total > 0 ? (
          <View style={styles.progressTrack}>
            <View style={[styles.progressFill, { width: `${progressPercent}%` }]} />
          </View>
        ) : null}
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
