import { CryptoDigestAlgorithm, digest } from 'expo-crypto'
import * as z from 'zod'
import { PrioritySemaphore } from '#shared/concurrency/priority-semaphore'
import { errorMessage } from '#shared/errors/error-message'
import { MOBILE_WEB_BUNDLE_PACK_STREAM_METHOD } from '#shared/mobile-web-bundle/bundle-rpc-contract'
import {
  MobileWebBundlePackEncoding,
  MobileWebBundlePackRecordReader,
  type MobileWebBundlePackCutRecord,
  type MobileWebBundlePackFrame,
  type MobileWebBundlePackRecord
} from '#shared/mobile-web-bundle/pack-stream-protocol'
import { pairedE2EENativeCodec } from '../encryption/paired-e2ee-native-codec'
import type { RpcClient } from '../rpc/rpc-client-contract'
import { markRpcDeliveryUnknown } from '../rpc/rpc-delivery-ambiguity'
import { MobileWebBundleFetchError } from './mobile-web-bundle-fetch-refusal'
import { readMobileWebBundleErrorCode } from './mobile-web-bundle-operations'
import { decodeMobileWebBundleRange } from './mobile-web-bundle-range-decode'
import type { MobileWebBundleAssetRead } from './mobile-web-bundle-reply-schemas'
import { MOBILE_WEB_BUNDLE_WINDOW_STALL_MS, nextStallCheck } from './mobile-web-bundle-stall'

const MAX_CONCURRENT_UNPACK_WORKERS = 4

let nextPackStreamId = 0

function allocatePackStreamId(): number {
  nextPackStreamId = nextPackStreamId >= 0xffffffff ? 1 : nextPackStreamId + 1
  return nextPackStreamId
}

const packStartEventSchema = z.looseObject({
  type: z.literal('start'),
  streamId: z.number().int(),
  buildId: z.string(),
  assetCount: z.number().int().nonnegative()
})

const packEndEventSchema = z.looseObject({
  type: z.literal('end'),
  streamId: z.number().int(),
  assetCount: z.number().int().nonnegative(),
  totalFrames: z.number().int().nonnegative(),
  totalWireBytes: z.number().int().nonnegative()
})

const packErrorEventSchema = z.looseObject({
  type: z.literal('error'),
  message: z.string().optional(),
  error: z.looseObject({ code: z.string().optional(), message: z.string().optional() }).optional()
})

class PackStreamFallbackError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'PackStreamFallbackError'
  }
}

export function isPackStreamFallbackError(error: unknown): error is PackStreamFallbackError {
  return error instanceof PackStreamFallbackError
}

type MobileWebBundlePackFetchArgs = {
  client: RpcClient
  buildId: string
  entries: readonly MobileWebBundleAssetRead[]
  signal?: AbortSignal
  onActivity: () => void
  onFrameBytes: (bytes: number) => void
  onAssetVerified: (entry: MobileWebBundleAssetRead, bytes: Uint8Array) => void
  // The record the stream stopped inside, if any, before the fetch rejects.
  onCut: (record: MobileWebBundlePackCutRecord) => void
}

async function verifyPackedRecordAsset(
  entry: MobileWebBundleAssetRead,
  record: MobileWebBundlePackRecord,
  native: ReturnType<typeof pairedE2EENativeCodec>
): Promise<Uint8Array> {
  const inflated = await inflatePackedRecord(entry, record, native)
  if (inflated.byteLength !== entry.byteLength) {
    throw new MobileWebBundleFetchError(
      inflated.byteLength > entry.byteLength ? 'asset-overlong' : 'asset-short',
      `bundle asset ${entry.path} inflated to ${inflated.byteLength} of ${entry.byteLength} declared bytes`
    )
  }
  const hashed = toHex(new Uint8Array(await digest(CryptoDigestAlgorithm.SHA256, inflated)))
  if (hashed !== entry.sha256) {
    throw new MobileWebBundleFetchError(
      'asset-checksum-mismatch',
      `bundle asset ${entry.path} hashed ${hashed}, not ${entry.sha256}`
    )
  }
  return inflated
}

function classifyPackErrorEvent(
  event: z.output<typeof packErrorEventSchema>,
  receivedAnyFrame: boolean
): Error {
  const errorCode = event.error?.code
  const message = event.error?.message ?? event.message ?? 'pack stream failed'
  const contractCode = readMobileWebBundleErrorCode(new Error(message))
  if (
    !receivedAnyFrame &&
    (errorCode === 'method_not_found' || contractCode === 'mobile_web_bundle_unavailable')
  ) {
    return new PackStreamFallbackError(message)
  }
  return contractCode !== null ? new Error(message) : markRpcDeliveryUnknown(new Error(message))
}

function validatePackRecordEntry(
  record: MobileWebBundlePackRecord,
  entryByPath: ReadonlyMap<string, MobileWebBundleAssetRead>,
  pendingPaths: Set<string>
): MobileWebBundleAssetRead {
  const entry = entryByPath.get(record.path)
  if (!entry || !pendingPaths.delete(record.path)) {
    throw new MobileWebBundleFetchError(
      'range-undecodable',
      `pack stream delivered unexpected or duplicate asset ${record.path}`
    )
  }
  if (record.rawByteLength !== entry.byteLength) {
    throw new MobileWebBundleFetchError(
      record.rawByteLength > entry.byteLength ? 'asset-overlong' : 'asset-short',
      `pack stream declared ${record.rawByteLength} bytes for ${record.path}, expected ${entry.byteLength}`
    )
  }
  return entry
}

type PackStreamEventContext = {
  streamId: number
  buildId: string
  getExpectedSeq: () => number
  getReceivedAnyFrame: () => boolean
  recordReader: MobileWebBundlePackRecordReader
  pendingPaths: ReadonlySet<string>
  unpackTasks: readonly Promise<void>[]
  finishSuccess: () => void
  finishError: (error: Error) => void
}

function handlePackControlEvent(event: unknown, ctx: PackStreamEventContext): void {
  const start = packStartEventSchema.safeParse(event)
  if (start.success) {
    if (start.data.streamId !== ctx.streamId || start.data.buildId !== ctx.buildId) {
      ctx.finishError(
        new MobileWebBundleFetchError(
          'range-undecodable',
          'pack stream start mismatched requested build or stream id'
        )
      )
    }
    return
  }
  const end = packEndEventSchema.safeParse(event)
  if (end.success) {
    const expectedSeq = ctx.getExpectedSeq()
    if (end.data.streamId !== ctx.streamId || end.data.totalFrames !== expectedSeq) {
      ctx.finishError(
        markRpcDeliveryUnknown(
          new Error(
            `mobile web bundle pack stream frame count mismatch: got ${expectedSeq}, expected ${end.data.totalFrames}`
          )
        )
      )
      return
    }
    try {
      ctx.recordReader.finish()
    } catch (error) {
      ctx.finishError(new MobileWebBundleFetchError('range-undecodable', errorMessage(error)))
      return
    }
    if (ctx.pendingPaths.size > 0) {
      ctx.finishError(
        new MobileWebBundleFetchError(
          'asset-short',
          `pack stream ended with ${ctx.pendingPaths.size} missing asset(s)`
        )
      )
      return
    }
    void Promise.all(ctx.unpackTasks).then(ctx.finishSuccess, (error: unknown) =>
      ctx.finishError(error instanceof Error ? error : new Error(errorMessage(error)))
    )
    return
  }
  const failed = packErrorEventSchema.safeParse(event)
  if (failed.success) {
    ctx.finishError(classifyPackErrorEvent(failed.data, ctx.getReceivedAnyFrame()))
  }
}

export function fetchMobileWebBundlePackStream(args: MobileWebBundlePackFetchArgs): Promise<void> {
  const { client, buildId, entries, signal } = args
  if (entries.length === 0) {
    return Promise.resolve()
  }
  const native = pairedE2EENativeCodec()
  const streamId = allocatePackStreamId()
  const entryByPath = new Map(entries.map((entry) => [entry.path, entry]))
  const pendingPaths = new Set(entries.map((entry) => entry.path))
  // Largest assets first so big scripts begin decompressing while smaller assets trail in.
  const orderedPaths = [...entries]
    .sort((a, b) => (b.brotliByteLength ?? b.byteLength) - (a.brotliByteLength ?? a.byteLength))
    .map((entry) => entry.path)
  const recordReader = new MobileWebBundlePackRecordReader()
  const unpackSlots = new PrioritySemaphore(MAX_CONCURRENT_UNPACK_WORKERS)
  const unpackTasks: Promise<void>[] = []

  return new Promise<void>((resolve, reject) => {
    let settled = false
    let expectedSeq = 0
    let receivedAnyFrame = false
    let stallTimer: ReturnType<typeof setTimeout> | null = null
    let unsubscribeStream: (() => void) | null = null
    let unsubscribeState: (() => void) | null = null
    const unpackAbort = new AbortController()

    const cleanup = (): void => {
      if (stallTimer !== null) {
        clearTimeout(stallTimer)
        stallTimer = null
      }
      unpackAbort.abort()
      signal?.removeEventListener('abort', onCallerAbort)
      unsubscribeState?.()
      unsubscribeState = null
      unsubscribeStream?.()
      unsubscribeStream = null
    }
    const finishError = (error: Error): void => {
      if (!settled) {
        settled = true
        cleanup()
        const cut = recordReader.cutRecord()
        if (cut !== null) {
          args.onCut(cut)
        }
        reject(error)
      }
    }
    const finishSuccess = (): void => {
      if (!settled) {
        settled = true
        cleanup()
        resolve()
      }
    }
    const armStallTimer = (
      delayMs = MOBILE_WEB_BUNDLE_WINDOW_STALL_MS,
      quietSince = Date.now()
    ): void => {
      if (stallTimer !== null) {
        clearTimeout(stallTimer)
      }
      if (settled) {
        return
      }
      stallTimer = setTimeout(() => {
        // Another fetch's windows say nothing about this stream, so only its own frames and the link count.
        const next = nextStallCheck(client, quietSince, 0)
        if (next !== null) {
          armStallTimer(next.delayMs, next.quietSince)
          return
        }
        const message = `mobile web bundle pack stream stalled: no frame arrived in ${Date.now() - quietSince}ms`
        finishError(
          !receivedAnyFrame && client.getState() === 'connected'
            ? new PackStreamFallbackError(message)
            : markRpcDeliveryUnknown(new Error(message))
        )
      }, delayMs)
    }
    const onCallerAbort = (): void =>
      finishError(new MobileWebBundleFetchError('fetch-stopped', 'mobile web bundle fetch aborted'))

    if (signal?.aborted) {
      onCallerAbort()
      return
    }
    signal?.addEventListener('abort', onCallerAbort, { once: true })

    const scheduleAssetVerify = (record: MobileWebBundlePackRecord): void => {
      const entry = validatePackRecordEntry(record, entryByPath, pendingPaths)
      const task = (async () => {
        const release = await unpackSlots.acquire(0, unpackAbort.signal).catch(() => null)
        if (release === null) {
          return
        }
        try {
          if (settled) {
            return
          }
          const verified = await verifyPackedRecordAsset(entry, record, native)
          if (!settled) {
            args.onAssetVerified(entry, verified)
          }
        } finally {
          release()
        }
      })()
      task.catch((error: unknown) =>
        finishError(error instanceof Error ? error : new Error(errorMessage(error)))
      )
      unpackTasks.push(task)
    }

    const onPackStreamFrame = (frame: MobileWebBundlePackFrame): void => {
      if (settled || frame.streamId !== streamId) {
        return
      }
      receivedAnyFrame = true
      args.onActivity()
      armStallTimer()
      if (frame.seq !== expectedSeq) {
        finishError(
          markRpcDeliveryUnknown(
            new Error(
              `mobile web bundle pack stream frame out of order: got ${frame.seq}, expected ${expectedSeq}`
            )
          )
        )
        return
      }
      expectedSeq += 1
      args.onFrameBytes(frame.payload.byteLength)
      try {
        recordReader.push(frame.payload, scheduleAssetVerify)
      } catch (error) {
        finishError(
          error instanceof MobileWebBundleFetchError
            ? error
            : new MobileWebBundleFetchError('range-undecodable', errorMessage(error))
        )
      }
    }

    const onEvent = (event: unknown): void => {
      if (settled) {
        return
      }
      args.onActivity()
      armStallTimer()
      handlePackControlEvent(event, {
        streamId,
        buildId,
        getExpectedSeq: () => expectedSeq,
        getReceivedAnyFrame: () => receivedAnyFrame,
        recordReader,
        pendingPaths,
        unpackTasks,
        finishSuccess,
        finishError
      })
    }

    const startGeneration = client.getGeneration?.()
    if (client.getState() !== 'connected') {
      finishError(markRpcDeliveryUnknown(new Error('mobile web bundle pack stream: not connected')))
      return
    }
    unsubscribeState = client.onStateChange((state) => {
      if (state !== 'connected' || client.getGeneration?.() !== startGeneration) {
        finishError(
          markRpcDeliveryUnknown(new Error('mobile web bundle pack stream: connection interrupted'))
        )
      }
    })
    armStallTimer()
    unsubscribeStream = client.subscribe(
      MOBILE_WEB_BUNDLE_PACK_STREAM_METHOD,
      { buildId, paths: orderedPaths, allowBrotli: native !== null, streamId },
      onEvent,
      {
        onPackStreamFrame,
        holdReplay: () => {
          finishError(
            markRpcDeliveryUnknown(new Error('mobile web bundle pack stream: connection migrated'))
          )
          return true
        }
      }
    )
  })
}

async function inflatePackedRecord(
  entry: MobileWebBundleAssetRead,
  record: MobileWebBundlePackRecord,
  native: ReturnType<typeof pairedE2EENativeCodec>
): Promise<Uint8Array<ArrayBuffer>> {
  if (record.encoding === MobileWebBundlePackEncoding.Identity) {
    return record.wireBytes
  }
  if (record.encoding === MobileWebBundlePackEncoding.Gzip) {
    return new Uint8Array(
      decodeMobileWebBundleRange(
        { path: entry.path, offset: 0, encoding: 'gzip' },
        record.wireBytes,
        entry.byteLength
      )
    )
  }
  if (record.encoding === MobileWebBundlePackEncoding.Brotli) {
    if (!native) {
      throw new MobileWebBundleFetchError(
        'range-undecodable',
        `bundle asset ${entry.path} arrived brotli-encoded without native codec`
      )
    }
    try {
      return await native.brotliDecompress(record.wireBytes, entry.byteLength + 1)
    } catch (error) {
      throw new MobileWebBundleFetchError(
        'range-undecodable',
        `bundle asset ${entry.path} is not valid brotli: ${errorMessage(error)}`
      )
    }
  }
  throw new MobileWebBundleFetchError(
    'range-undecodable',
    `bundle asset ${entry.path} arrived in unknown pack encoding ${String(record.encoding)}`
  )
}

const toHex = (bytes: Uint8Array): string =>
  Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('')
