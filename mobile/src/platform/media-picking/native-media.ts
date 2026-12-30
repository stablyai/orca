import { FileMode } from 'expo-file-system'
import {
  BRIDGE_MEDIA_READ_MAX_BYTES,
  mediaNameParamsSchema,
  mediaCaptureParamsSchema,
  mediaPickParamsSchema,
  mediaReadParamsSchema,
  mediaReleaseParamsSchema,
  mediaSkippedParamsSchema,
  type BridgeMediaSkipped,
  type BridgeMediaSource
} from '../../mobile-web-shell/bridge/native-capabilities/bridge-media-verbs'
import type { BridgeNativeVerb } from '../../mobile-web-shell/bridge/native-capabilities/bridge-native-verbs'
import { BridgeNativeVerbRefusedError } from '../../mobile-web-shell/host-bridge/bridge-host-errors'
import { pickedName, readAssets, type PickedAsset, type PickerResult } from './native-media-assets'
import type {
  MediaHandleRegistry,
  StagedMedia
} from '../../mobile-web-shell/native-capabilities/media-handle-registry'
import { CLIPBOARD_IMAGE_MAX_SOURCE_BYTES as MEDIA_STAGED_MAX_BYTES } from '../../../../src/shared/clipboard/clipboard-image'
import { MobileImageBase64Accumulator } from '../../files/attachments/mobile-image-base64-accumulator'

// Stage native media behind handles because raw/base64 image sizes exceed reply caps; inject device calls to test provider/cancel/size failures.

export type NativeMediaFileHandle = {
  offset: number | null
  readBytes: (length: number) => Promise<Uint8Array>
  close: () => void
}

export type NativeMediaFile = {
  readonly size: number
  open: (mode?: FileMode) => NativeMediaFileHandle
}

export type NativeMediaDeps = {
  readonly registry: MediaHandleRegistry
  // Bound selection by remaining registry room when the picker supports a limit.
  readonly launchLibrary: (options: { multiple: boolean; limit: number }) => Promise<PickerResult>
  readonly launchFiles: (options: { multiple: boolean; limit: number }) => Promise<PickerResult>
  readonly requestCameraPermission: () => Promise<boolean>
  readonly launchCamera: () => Promise<PickerResult>
  readonly readClipboardImage: () => Promise<{
    readonly data: string
    readonly size?: { readonly width: number; readonly height: number }
  } | null>
  readonly stageBase64: (base64: string) => string | Promise<string>
  readonly openFile: (uri: string) => NativeMediaFile
  readonly ownsStagedUri: (uri: string) => boolean
  readonly copyIntoCache: (uri: string) => string | Promise<string>
  // Sweep refused picks before minting; no registry handle exists to own their cleanup.
  readonly discard: (uri: string) => void
  // Only return a partial multi-select when the active page can query native.media.skipped.
  readonly reportsSkipped: () => boolean
}

const CLIPBOARD_STAGED_MIME = 'image/png'

const UNKNOWN_STAGED_MIME = 'application/octet-stream'

const DATA_URL_PREFIX_RE = /^data:image\/[a-z0-9.+-]+;base64,/i

export function createNativeMediaVerbServer(
  deps: NativeMediaDeps
): (verb: BridgeNativeVerb, params: unknown) => Promise<unknown> {
  type StageOutcome = {
    readonly staged: StagedMedia[]
    readonly skipped: BridgeMediaSkipped
  }
  const NO_SKIPPED: BridgeMediaSkipped = { count: 0, reason: null }
  let lastPickSkipped: { generation: number; skipped: BridgeMediaSkipped } = {
    generation: -1,
    skipped: NO_SKIPPED
  }

  // Read authoritative staged-file sizes: picker metadata can be absent or wrong.
  async function stage(assets: readonly PickedAsset[], multiple: boolean): Promise<StageOutcome> {
    const staged: StagedMedia[] = []
    let firstFailure: { readonly error: unknown } | null = null
    let skippedCount = 0
    let skippedReason: BridgeMediaSkipped['reason'] = null
    for (let index = 0; index < assets.length; index += 1) {
      const asset = assets[index]!
      // Delete only owned files; provider URIs are never ours to unlink.
      let adoptedUri: string | null = null
      try {
        const uri = await adopt(asset, (ownedUri) => {
          adoptedUri = ownedUri
        })
        const { size } = deps.openFile(uri)
        refuseOverStagingCeiling(size)
        const name = pickedName(asset)
        staged.push({
          uri,
          mime: asset.mimeType ?? UNKNOWN_STAGED_MIME,
          byteLength: size,
          ...(asset.width === undefined ? {} : { width: asset.width }),
          ...(asset.height === undefined ? {} : { height: asset.height }),
          ...(name === null ? {} : { name })
        })
      } catch (error) {
        if (adoptedUri !== null) {
          discardQuietly(adoptedUri)
        }
        if (!multiple || assets.length <= 1 || !deps.reportsSkipped()) {
          for (const item of staged) {
            discardQuietly(item.uri)
          }
          discardOwnedAssets(assets.slice(index + 1))
          throw error
        }
        // Keep the first refusal so an all-invalid multi-select still reports a typed reason.
        firstFailure ??= { error }
        skippedCount += 1
        if (
          error instanceof BridgeNativeVerbRefusedError &&
          error.code === 'native_media_too_large'
        ) {
          skippedReason = 'native_media_too_large'
        } else if (skippedReason === null) {
          skippedReason = 'unreadable'
        }
        console.warn('[web-shell-bridge] skipped unstageable picked media item', error)
      }
    }
    if (staged.length === 0 && firstFailure !== null) {
      throw firstFailure.error
    }
    return {
      staged,
      skipped: skippedCount > 0 ? { count: skippedCount, reason: skippedReason } : NO_SKIPPED
    }
  }

  // Adopt provider URIs into cache so release/TTL can delete the file without touching the provider’s original.
  async function adopt(asset: PickedAsset, onOwned: (uri: string) => void): Promise<string> {
    if (deps.ownsStagedUri(asset.uri)) {
      onOwned(asset.uri)
      return asset.uri
    }
    // Weigh before copying: Expo content: reads are whole-file only. Provider size zero means unknown or empty, so refuse rather than allocate an unbounded item.
    const weighed = deps.openFile(asset.uri).size
    if (weighed <= 0) {
      throw new Error(`a picked item could not be weighed before reading it: ${asset.uri}`)
    }
    refuseOverStagingCeiling(weighed)
    const copy = await deps.copyIntoCache(asset.uri)
    // Reject an unowned copy before recording ownership; neither it nor the provider’s original is ours to unlink.
    if (!deps.ownsStagedUri(copy)) {
      throw new Error(`a picker answered a uri this shell does not own: ${asset.uri}`)
    }
    onOwned(copy)
    return copy
  }

  function refuseOverStagingCeiling(size: number): void {
    if (size > MEDIA_STAGED_MAX_BYTES) {
      throw new BridgeNativeVerbRefusedError(
        'native_media_too_large',
        `a picked item is ${size} bytes, over the ${MEDIA_STAGED_MAX_BYTES} this shell stages`
      )
    }
  }

  function discardOwnedAssets(assets: readonly PickedAsset[]): void {
    for (const asset of assets) {
      if (deps.ownsStagedUri(asset.uri)) {
        discardQuietly(asset.uri)
      }
    }
  }

  function discardQuietly(uri: string): void {
    try {
      deps.discard(uri)
    } catch (error) {
      // Best-effort cache cleanup must not replace the original refusal.
      console.warn('[web-shell-bridge] a picked file could not be deleted', { uri }, error)
    }
  }

  async function pickFrom(
    source: BridgeMediaSource | 'camera',
    multiple: boolean,
    isCurrent: () => boolean
  ): Promise<StageOutcome> {
    // Check room before the OS copies a selection that mint would refuse.
    const room = deps.registry.remainingCapacity()
    if (room <= 0) {
      throw new BridgeNativeVerbRefusedError(
        'native_media_handle_cap',
        'this page is holding every staged item it may; release one before picking again'
      )
    }
    if (source === 'clipboard') {
      const image = await deps.readClipboardImage()
      if (image === null || !isCurrent()) {
        return { staged: [], skipped: NO_SKIPPED }
      }
      const base64 = image.data.replace(DATA_URL_PREFIX_RE, '')
      const uri = await deps.stageBase64(base64)
      return stage(
        [
          {
            uri,
            mimeType: CLIPBOARD_STAGED_MIME,
            ...(image.size === undefined
              ? {}
              : { width: image.size.width, height: image.size.height })
          }
        ],
        false
      )
    }
    // DocumentPicker ignores room; enforce count before staging any bytes.
    function withinRoom(assets: readonly PickedAsset[]): readonly PickedAsset[] {
      if (assets.length > room) {
        discardOwnedAssets(assets)
        throw new BridgeNativeVerbRefusedError(
          'native_media_handle_cap',
          `that pick answered ${assets.length} items and this page has room for ${room}`
        )
      }
      return assets
    }

    // Expo’s OS library picker needs no permission preflight; an extra denial could block a pick the OS would allow. The camera does.
    if (source === 'camera' && !(await deps.requestCameraPermission())) {
      throw new BridgeNativeVerbRefusedError('native_media_permission_denied', 'camera denied')
    }
    // The page may have been replaced while the prompt was up; never open the camera for it.
    if (source === 'camera' && !isCurrent()) {
      return { staged: [], skipped: NO_SKIPPED }
    }
    // Another pick may have filled the page during the prompt; refuse before the user takes a photo.
    if (source === 'camera' && deps.registry.remainingCapacity() <= 0) {
      throw new BridgeNativeVerbRefusedError(
        'native_media_handle_cap',
        'this page is holding every staged item it may; release one before picking again'
      )
    }
    const assets = readAssets(
      await (source === 'library'
        ? deps.launchLibrary({ multiple, limit: room })
        : source === 'camera'
          ? deps.launchCamera()
          : deps.launchFiles({ multiple, limit: room }))
    )
    if (!isCurrent()) {
      discardOwnedAssets(assets)
      return { staged: [], skipped: NO_SKIPPED }
    }
    return stage(withinRoom(assets), multiple)
  }

  // Decode chunks before joining; concatenating independently padded base64 corrupts the file.
  async function readRange(uri: string, start: number, end: number): Promise<string> {
    const handle = deps.openFile(uri).open(FileMode.ReadOnly)
    try {
      handle.offset = start
      const accumulator = new MobileImageBase64Accumulator()
      let read = start
      while (read < end) {
        const bytes = await handle.readBytes(Math.min(BRIDGE_MEDIA_READ_MAX_BYTES, end - read))
        if (bytes.byteLength === 0) {
          break
        }
        read += bytes.byteLength
        accumulator.append(bytes)
      }
      return accumulator.finish()
    } finally {
      handle.close()
    }
  }

  return async (verb, params) => {
    if (verb === 'native.media.pick' || verb === 'native.media.capture') {
      // A capture is a single-item pick from the camera.
      const { source, multiple } =
        verb === 'native.media.pick'
          ? mediaPickParamsSchema.parse(params)
          : {
              ...mediaCaptureParamsSchema.parse(params),
              source: 'camera' as const,
              multiple: false
            }
      const generation = deps.registry.generation
      const isCurrent = (): boolean => deps.registry.generation === generation
      const tracksSkipped = multiple && source !== 'clipboard'
      let outcome: StageOutcome
      try {
        outcome = await pickFrom(source, multiple, isCurrent)
      } catch (error) {
        if (tracksSkipped) {
          lastPickSkipped = { generation, skipped: NO_SKIPPED }
        }
        throw error
      }
      const { staged, skipped } = outcome
      if (!isCurrent()) {
        for (const item of staged) {
          discardQuietly(item.uri)
        }
        return { items: [] }
      }
      const items = deps.registry.mint(staged)
      if (tracksSkipped) {
        lastPickSkipped = { generation, skipped }
      }
      return { items }
    }
    if (verb === 'native.media.read') {
      const { handle, offset, length } = mediaReadParamsSchema.parse(params)
      const range = deps.registry.read(handle, offset, length)
      return { base64: await readRange(range.uri, range.start, range.end), eof: range.eof }
    }
    if (verb === 'native.media.name') {
      const { handle } = mediaNameParamsSchema.parse(params)
      return { name: deps.registry.name(handle) }
    }
    if (verb === 'native.media.skipped') {
      mediaSkippedParamsSchema.parse(params)
      const current = lastPickSkipped
      lastPickSkipped = { generation: -1, skipped: NO_SKIPPED }
      return current.generation === deps.registry.generation ? current.skipped : NO_SKIPPED
    }
    const { handle } = mediaReleaseParamsSchema.parse(params)
    return { released: deps.registry.release(handle) }
  }
}
