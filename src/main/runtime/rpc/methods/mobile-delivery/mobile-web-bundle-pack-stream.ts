import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import {
  MOBILE_WEB_BUNDLE_PACK_FRAME_BYTES,
  MOBILE_WEB_BUNDLE_PACK_STREAM_METHOD,
  type MobileWebBundleErrorCode,
  type MobileWebBundlePackStreamParams
} from '#shared/mobile-web-bundle/bundle-rpc-contract'
import {
  mobileWebBundleAssets,
  mobileWebBundleBrotliPath,
  type MobileWebBundleAsset
} from '#shared/mobile-web-bundle/manifest-contract'
import {
  encodeMobileWebBundlePackFrame,
  encodeMobileWebBundlePackRecordHeader,
  MobileWebBundlePackEncoding
} from '#shared/mobile-web-bundle/pack-stream-protocol'
import { isClientDisconnectedError } from '../../../client/runtime-client-disconnect'
import { InvalidArgumentError, type RpcContext } from '../../core'
import type { RpcBinarySender } from '../../transports/rpc-binary-sender'
import type { BundledMobileWebBundle } from './bundled-mobile-web-bundle'
import {
  readMobileWebBundleAssetWindow,
  verifyMobileWebBundleAsset
} from './mobile-web-bundle-asset-reader'
import { encodeMobileWebBundleRange } from './mobile-web-bundle-range-encoding'
import {
  acquireMobileWebBundleReadSlot,
  mobileWebBundleReadBucket
} from './mobile-web-bundle-read-admission'

const BACKLOG_RETRY_DELAY_MS = 10
// One 128 KiB frame at about 1.5 KB/s; the phone gives a link that still delivers as long.
const BACKLOG_MAX_WAIT_MS = 90_000

const activePackStreams = new Map<string, AbortController>()

function streamRegistryKey(bucket: string, streamId: number): string {
  return `${bucket}:${streamId}`
}

export function cancelMobileWebBundlePackStream(ctx: RpcContext, streamId: number): boolean {
  const key = streamRegistryKey(mobileWebBundleReadBucket(ctx), streamId)
  const controller = activePackStreams.get(key)
  if (!controller) {
    return false
  }
  controller.abort()
  return true
}

function bundleError(code: MobileWebBundleErrorCode): InvalidArgumentError {
  return new InvalidArgumentError(code)
}

function waitForBacklogSlot(signal: AbortSignal): Promise<void> {
  if (signal.aborted) {
    return Promise.resolve()
  }
  return new Promise((resolve) => {
    const onAbort = (): void => {
      clearTimeout(timer)
      resolve()
    }
    const timer = setTimeout(() => {
      signal.removeEventListener('abort', onAbort)
      resolve()
    }, BACKLOG_RETRY_DELAY_MS)
    signal.addEventListener('abort', onAbort, { once: true })
  })
}

async function sendFrameWithBackpressure(
  sendBinary: RpcBinarySender,
  frame: Uint8Array,
  signal: AbortSignal
): Promise<void> {
  const deadline = Date.now() + BACKLOG_MAX_WAIT_MS
  while (!signal.aborted) {
    const result = sendBinary(frame, {
      dropWhenBacklogged: true,
      method: MOBILE_WEB_BUNDLE_PACK_STREAM_METHOD
    })
    if (result === 'backlogged') {
      if (Date.now() >= deadline) {
        throw new Error('client_disconnected')
      }
      await waitForBacklogSlot(signal)
      continue
    }
    if (result === false) {
      throw new Error('client_disconnected')
    }
    return
  }
  throw new Error('client_disconnected')
}

async function readPackedAssetWire(
  root: string,
  asset: MobileWebBundleAsset,
  allowBrotli: boolean
): Promise<{ encoding: MobileWebBundlePackEncoding; bytes: Buffer }> {
  if (
    allowBrotli &&
    asset.brotliByteLength !== undefined &&
    asset.brotliByteLength < asset.byteLength
  ) {
    const compressed = await readFile(join(root, mobileWebBundleBrotliPath(asset.path)))
    if (compressed.byteLength !== asset.brotliByteLength) {
      throw new Error(
        `short brotli read of ${asset.path}: ${compressed.byteLength} of ${asset.brotliByteLength}`
      )
    }
    return { encoding: MobileWebBundlePackEncoding.Brotli, bytes: compressed }
  }
  const raw = await readMobileWebBundleAssetWindow(root, asset, 0, asset.byteLength)
  if (!allowBrotli && raw.byteLength > 256) {
    const encoded = await encodeMobileWebBundleRange(raw)
    if (encoded.encoding === 'gzip') {
      return { encoding: MobileWebBundlePackEncoding.Gzip, bytes: encoded.bytes }
    }
  }
  return { encoding: MobileWebBundlePackEncoding.Identity, bytes: raw }
}

function resolvePackStreamAssets(
  bundle: BundledMobileWebBundle,
  params: MobileWebBundlePackStreamParams
): MobileWebBundleAsset[] {
  if (params.buildId !== bundle.manifest.buildId) {
    throw bundleError('mobile_web_bundle_build_changed')
  }
  const assetByPath = new Map(
    mobileWebBundleAssets(bundle.manifest).map((asset) => [asset.path, asset])
  )
  const assets: MobileWebBundleAsset[] = []
  for (const path of params.paths) {
    const asset = assetByPath.get(path)
    if (!asset) {
      throw bundleError('mobile_web_bundle_asset_unknown')
    }
    assets.push(asset)
  }
  return assets
}

export async function runMobileWebBundlePackStream(args: {
  loadBundle: () => Promise<BundledMobileWebBundle>
  params: MobileWebBundlePackStreamParams
  ctx: RpcContext
  emit: (data: unknown) => void
}): Promise<void> {
  const { loadBundle, params, ctx, emit } = args
  const sendBinary = ctx.sendBinary
  if (!sendBinary) {
    throw bundleError('mobile_web_bundle_unavailable')
  }

  const bucket = mobileWebBundleReadBucket(ctx)
  const key = streamRegistryKey(bucket, params.streamId)
  // Register before loading the bundle so an early cancel stops the stream before it starts.
  activePackStreams.get(key)?.abort()
  const controller = new AbortController()
  activePackStreams.set(key, controller)
  const onDisconnect = (): void => controller.abort()
  if (ctx.signal?.aborted) {
    controller.abort()
  } else {
    ctx.signal?.addEventListener('abort', onDisconnect, { once: true })
  }

  let release: (() => void) | null = null
  let currentPath = ''
  try {
    const bundle = await loadBundle()
    if (controller.signal.aborted) {
      throw new Error('client_disconnected')
    }
    const assets = resolvePackStreamAssets(bundle, params)

    release = acquireMobileWebBundleReadSlot(bucket)
    if (!release) {
      throw bundleError('mobile_web_bundle_read_limited')
    }

    const frameBuffer = new Uint8Array(MOBILE_WEB_BUNDLE_PACK_FRAME_BYTES)
    let buffered = 0
    let seq = 0
    let totalWireBytes = 0

    const flushFrame = async (): Promise<void> => {
      if (buffered === 0) {
        return
      }
      const payload = frameBuffer.subarray(0, buffered)
      const encoded = encodeMobileWebBundlePackFrame({
        streamId: params.streamId,
        seq,
        payload
      })
      seq += 1
      totalWireBytes += buffered
      buffered = 0
      await sendFrameWithBackpressure(sendBinary, encoded, controller.signal)
    }

    const appendBytes = async (chunk: Uint8Array): Promise<void> => {
      let offset = 0
      while (offset < chunk.byteLength) {
        if (controller.signal.aborted) {
          throw new Error('client_disconnected')
        }
        const space = frameBuffer.byteLength - buffered
        const take = Math.min(space, chunk.byteLength - offset)
        frameBuffer.set(chunk.subarray(offset, offset + take), buffered)
        buffered += take
        offset += take
        if (buffered === frameBuffer.byteLength) {
          await flushFrame()
        }
      }
    }

    currentPath = assets[0]?.path ?? ''
    if (controller.signal.aborted) {
      throw new Error('client_disconnected')
    }
    emit({
      type: 'start',
      streamId: params.streamId,
      buildId: bundle.manifest.buildId,
      assetCount: assets.length
    })
    for (const asset of assets) {
      currentPath = asset.path
      if (controller.signal.aborted) {
        throw new Error('client_disconnected')
      }
      if (!(await verifyMobileWebBundleAsset(bundle.root, bundle.manifest.buildId, asset))) {
        throw bundleError('mobile_web_bundle_asset_changed')
      }
      if (controller.signal.aborted) {
        throw new Error('client_disconnected')
      }
      const wire = await readPackedAssetWire(bundle.root, asset, params.allowBrotli)
      const header = encodeMobileWebBundlePackRecordHeader({
        path: asset.path,
        encoding: wire.encoding,
        rawByteLength: asset.byteLength,
        wireByteLength: wire.bytes.byteLength
      })
      await appendBytes(header)
      await appendBytes(wire.bytes)
    }
    await flushFrame()
    if (!controller.signal.aborted) {
      emit({
        type: 'end',
        streamId: params.streamId,
        assetCount: assets.length,
        totalFrames: seq,
        totalWireBytes
      })
    }
  } catch (error) {
    if (error instanceof InvalidArgumentError || isClientDisconnectedError(error)) {
      throw error
    }
    console.warn(`[mobile-web-bundle] pack stream read failed for ${currentPath}:`, error)
    throw bundleError('mobile_web_bundle_asset_changed')
  } finally {
    ctx.signal?.removeEventListener('abort', onDisconnect)
    if (activePackStreams.get(key) === controller) {
      activePackStreams.delete(key)
    }
    release?.()
  }
}
