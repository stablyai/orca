import { CryptoDigestAlgorithm, digest } from 'expo-crypto'
import { PrioritySemaphore } from '../../../../src/shared/concurrency/priority-semaphore'
import { mobileWebBundleManifestRead } from './mobile-web-bundle-operations'
import {
  mobileWebBundleAssets,
  shellDownloadedAssets,
  type MobileWebBundleAssetRead,
  type MobileWebBundleManifestRead,
  type MobileWebBundleManifestReply
} from './mobile-web-bundle-reply-schemas'
import type { RpcClient } from '../rpc/rpc-client-contract'
import { MobileWebBundleFetchError } from './mobile-web-bundle-fetch-refusal'
import { markRpcDeliveryUnknown } from '../rpc/rpc-delivery-ambiguity'
import { runRpcOperation } from '../rpc/rpc-operation'
import {
  fetchMobileWebBundlePackStream,
  isPackStreamFallbackError
} from './mobile-web-bundle-pack-fetch'
import {
  mobileWebBundleWindowReader,
  type MobileWebBundleWindowReader
} from './mobile-web-bundle-window-reader'
import {
  assertWindowDescribesAsset,
  assertWindowFillsItsSlot,
  windowSlotBytes,
  type MobileWebBundleWindowStream
} from './mobile-web-bundle-window-checks'

// The host admits four window reads per connection; one reader per asset would serialize large scripts.
const MAX_CONCURRENT_WINDOW_READS = 4
// Shells on one host share its client, so their fetches share its read slots; per-fetch limits got the second fetch refused.
type ConnectionReads = { readonly slots: PrioritySemaphore; lastWindowAt: number }
const connectionReads = new WeakMap<RpcClient, ConnectionReads>()

function connectionReadsOf(client: RpcClient): ConnectionReads {
  let reads = connectionReads.get(client)
  if (reads === undefined) {
    reads = { slots: new PrioritySemaphore(MAX_CONCURRENT_WINDOW_READS), lastWindowAt: 0 }
    connectionReads.set(client, reads)
  }
  return reads
}

// Time fetch-wide inactivity; a queued read on a slow moving link can exceed a per-request stall budget (#29697).
export const MOBILE_WEB_BUNDLE_WINDOW_STALL_MS = 30_000
// Bound pending-read lifetimes so failed fetches release reassembly buffers after the queued-reply allowance.
const WINDOW_READ_BACKSTOP_MS =
  (MAX_CONCURRENT_WINDOW_READS + 1) * MOBILE_WEB_BUNDLE_WINDOW_STALL_MS

// Bytes are what the reader moves (a brotli copy where it reads one, else the asset); reused assets add none.
export type MobileWebBundleFetchProgress = {
  readonly completedAssets: number
  readonly totalAssets: number
  readonly receivedBytes: number
  readonly totalBytes: number
}

export type MobileWebBundleFetchResult = {
  readonly manifest: MobileWebBundleManifestRead
  readonly assets: ReadonlyMap<string, Uint8Array>
  // stageGeneration must copy every reused asset or fail rather than stage an incomplete tree (skipped catalogs aside).
  readonly reused: readonly string[]
  readonly totalBytes: number
  readonly elapsedMs: number
}

type AssetReassembly = {
  readonly entry: MobileWebBundleAssetRead
  readonly stream: MobileWebBundleWindowStream
  whole: Uint8Array<ArrayBuffer> | null
  outstandingWindows: number
}

// Reuse only matching content hash/length from immutable verified generations.
export type MobileWebBundleReusableAssets = {
  readonly has: (asset: MobileWebBundleAssetRead) => boolean
  // Stat without reading bytes; absent/short files fall back to download and checks never reject.
  readonly check: (asset: MobileWebBundleAssetRead) => Promise<boolean>
  // Save a verified asset as it lands, so a fetch of the same build after a cut link reads only the rest.
  readonly keep?: (asset: MobileWebBundleAssetRead, bytes: Uint8Array) => void
}

// Verify every asset hash before returning; report only wire bytes so reuse does not make progress jump then stall.
export async function fetchMobileWebBundle(args: {
  client: RpcClient
  signal?: AbortSignal
  onProgress?: (progress: MobileWebBundleFetchProgress) => void
  reusable?: MobileWebBundleReusableAssets
  // The manifest the caller already read; windows name its build id, so a build the desktop since replaced fails the fetch.
  opened?: MobileWebBundleManifestReply
  // The app's own screens and every language too, for a page that belongs to no one computer.
  asAppPage?: boolean
}): Promise<MobileWebBundleFetchResult> {
  const startedAt = Date.now()
  const stopped = new AbortController()
  throwIfCallerAborted(args.signal)
  const opened =
    args.opened ?? (await runRpcOperation(args.client, mobileWebBundleManifestRead, null))
  throwIfCallerAborted(args.signal)
  const manifest = opened.manifest
  const reader = mobileWebBundleWindowReader(args.client, opened)
  const connection = connectionReadsOf(args.client)
  // Before reuse: a skipped catalog an older generation lists may not be on disk there either.
  const wanted =
    args.asAppPage === true ? mobileWebBundleAssets(manifest) : shellDownloadedAssets(manifest)
  const candidates = new Set(
    args.reusable === undefined ? [] : wanted.filter((entry) => args.reusable?.has(entry))
  )
  const fetched = wanted.filter((entry) => !candidates.has(entry))
  const assets = new Map<string, Uint8Array>()
  const reused: string[] = []
  let receivedBytes = 0
  let downloadBytes = 0
  let downloadAssets = 0
  let downloadedAssets = 0
  let stallTimer: ReturnType<typeof setTimeout> | null = null
  let failStalled: (error: Error) => void = () => {}
  const stalled = new Promise<never>((_, reject) => {
    failStalled = reject
  })
  const disarmStallClock = (): void => {
    if (stallTimer !== null) {
      clearTimeout(stallTimer)
      stallTimer = null
    }
  }
  const armStallClock = (delayMs = MOBILE_WEB_BUNDLE_WINDOW_STALL_MS): void => {
    disarmStallClock()
    // A read that lands after the fetch settled must not leave a timer behind.
    if (stopped.signal.aborted) {
      return
    }
    stallTimer = setTimeout(() => {
      // Windows still arriving for another fetch on this connection mean this one waits for slots, not on a dead link.
      const idleMs = Date.now() - connection.lastWindowAt
      if (idleMs >= 0 && idleMs < MOBILE_WEB_BUNDLE_WINDOW_STALL_MS) {
        armStallClock(MOBILE_WEB_BUNDLE_WINDOW_STALL_MS - idleMs)
        return
      }
      stopped.abort()
      failStalled(
        markRpcDeliveryUnknown(
          new Error(
            `mobile web bundle fetch stalled: no window arrived in ${MOBILE_WEB_BUNDLE_WINDOW_STALL_MS}ms`
          )
        )
      )
    }, delayMs)
  }
  const reportProgress = (): void => {
    args.onProgress?.({
      completedAssets: downloadedAssets,
      totalAssets: downloadAssets,
      receivedBytes,
      totalBytes: downloadBytes
    })
  }

  const readWindow = async (asset: AssetReassembly, offset: number): Promise<void> => {
    // Reserve on the first admitted read so a burst of replies needn't allocate the whole file.
    asset.whole ??= new Uint8Array(asset.stream.byteLength)
    const reply = await reader.read(
      { buildId: manifest.buildId, path: asset.entry.path, offset },
      { timeoutMs: WINDOW_READ_BACKSTOP_MS }
    )
    // Any reply is connection activity, even one this fetch no longer wants; fetches waiting for its slot count on it.
    connection.lastWindowAt = Date.now()
    throwIfCallerAborted(args.signal)
    armStallClock()
    // A sibling already failed the fetch; this reply is not worth checking, decoding or reporting.
    if (stopped.signal.aborted) {
      return
    }
    assertWindowDescribesAsset(reply.header, asset.entry, manifest.buildId, offset)
    const bytes = reply.bytes(windowSlotBytes(asset.stream, offset, reader.windowBytes))
    assertWindowFillsItsSlot(
      asset.stream,
      offset,
      bytes.byteLength,
      reply.header.eof,
      reader.windowBytes
    )
    asset.whole.set(bytes, offset)
    asset.outstandingWindows -= 1
    if (asset.outstandingWindows === 0) {
      const verified = await verifyReassembledAsset(asset.entry, asset.whole, reader)
      throwIfCallerAborted(args.signal)
      // A sibling failed while this hashed; the fetch already rejected with that failure.
      if (stopped.signal.aborted) {
        return
      }
      assets.set(asset.entry.path, verified)
      args.reusable?.keep?.(asset.entry, verified)
      downloadedAssets += 1
    }
    // Per window, not per asset: the largest asset goes first, so asset completions bunch at the end.
    receivedBytes += bytes.byteLength
    reportProgress()
  }

  const readWindows = async (entries: readonly MobileWebBundleAssetRead[]): Promise<void> => {
    const queue = planAssetReads(entries, reader)
    if (queue.length === 0) {
      return
    }
    let nextOffset = 0
    const worker = async (): Promise<void> => {
      try {
        while (!stopped.signal.aborted) {
          // Take work before a slot, so a fetch with nothing left never waits behind another's reads.
          const asset = queue[0]
          if (asset === undefined) {
            return
          }
          const offset = nextOffset
          nextOffset += reader.windowBytes
          if (nextOffset >= asset.stream.byteLength) {
            queue.shift()
            nextOffset = 0
          }
          // Rejects only when this fetch stopped while waiting; the failure that stopped it is already reported.
          const release = await connection.slots.acquire(0, stopped.signal).catch(() => null)
          if (release === null) {
            return
          }
          try {
            // A sibling may fail between the grant and this resume.
            if (stopped.signal.aborted) {
              return
            }
            throwIfCallerAborted(args.signal)
            await readWindow(asset, offset)
          } finally {
            release()
          }
        }
      } catch (error) {
        // Stop sibling dispatch after failure so retained reads cannot consume the host slots needed by a retry.
        stopped.abort()
        throw error
      }
    }
    const windows = queue.reduce((sum, asset) => sum + asset.outstandingWindows, 0)
    const workers = Math.min(MAX_CONCURRENT_WINDOW_READS, windows)
    armStallClock()
    try {
      await Promise.race([Promise.all(Array.from({ length: workers }, () => worker())), stalled])
    } finally {
      disarmStallClock()
    }
  }

  const downloadEntries = async (entries: readonly MobileWebBundleAssetRead[]): Promise<void> => {
    if (entries.length === 0) {
      return
    }
    const streamed = await tryDownloadEntriesViaPackStream({
      opened,
      client: args.client,
      buildId: manifest.buildId,
      entries,
      signal: args.signal,
      connection,
      streamLength: reader.streamLength,
      getReceivedBytes: () => receivedBytes,
      setReceivedBytes: (next) => {
        receivedBytes = Math.min(downloadBytes, next)
        reportProgress()
      },
      onAssetVerified: (entry, verified) => {
        assets.set(entry.path, verified)
        args.reusable?.keep?.(entry, verified)
        downloadedAssets += 1
        reportProgress()
      }
    })
    if (!streamed) {
      await readWindows(entries)
    }
  }

  const countDownload = (entries: readonly MobileWebBundleAssetRead[]): void => {
    downloadAssets += entries.length
    downloadBytes += entries.reduce((sum, entry) => sum + reader.streamLength(entry), 0)
  }

  try {
    countDownload(fetched)
    // The caption's total before any byte, when it is not the whole bundle the session assumed.
    if (candidates.size > 0) {
      reportProgress()
    }
    // Overlap native cache stats with network reads rather than delaying download.
    const [, missed] = await Promise.all([
      downloadEntries(fetched),
      checkReusableCandidates(candidates, args.reusable, reused, stopped.signal, args.signal)
    ])
    throwIfCallerAborted(args.signal)
    if (missed.length > 0 && !stopped.signal.aborted) {
      countDownload(missed)
      reportProgress()
      await downloadEntries(missed)
    }
  } finally {
    stopped.abort()
    disarmStallClock()
  }
  // The final window sends nothing after its last reply, so no worker would see this abort.
  throwIfCallerAborted(args.signal)
  return { manifest, assets, reused, totalBytes: receivedBytes, elapsedMs: Date.now() - startedAt }
}

async function checkReusableCandidates(
  candidates: ReadonlySet<MobileWebBundleAssetRead>,
  reusable: MobileWebBundleReusableAssets | undefined,
  reused: string[],
  stoppedSignal: AbortSignal,
  callerSignal: AbortSignal | undefined
): Promise<MobileWebBundleAssetRead[]> {
  const missed: MobileWebBundleAssetRead[] = []
  for (const entry of candidates) {
    if (stoppedSignal.aborted) {
      break
    }
    throwIfCallerAborted(callerSignal)
    if (await reusable?.check(entry)) {
      reused.push(entry.path)
    } else {
      missed.push(entry)
    }
  }
  return missed
}

async function tryDownloadEntriesViaPackStream(args: {
  opened: MobileWebBundleManifestReply
  client: RpcClient
  buildId: string
  entries: readonly MobileWebBundleAssetRead[]
  signal?: AbortSignal
  connection: ConnectionReads
  streamLength: (entry: MobileWebBundleAssetRead) => number
  getReceivedBytes: () => number
  setReceivedBytes: (next: number) => void
  onAssetVerified: (entry: MobileWebBundleAssetRead, verified: Uint8Array) => void
}): Promise<boolean> {
  if (args.opened.packFrameBytes === undefined || typeof args.client.subscribe !== 'function') {
    return false
  }
  const release = await args.connection.slots.acquire(0, args.signal).catch(() => {
    throwIfCallerAborted(args.signal)
    return null
  })
  if (release === null) {
    return false
  }
  const bytesBefore = args.getReceivedBytes()
  const expectedBytes = args.entries.reduce((sum, entry) => sum + args.streamLength(entry), 0)
  let frameBytes = 0
  let verifiedBytes = 0
  const syncProgressBytes = (): void => {
    const advanced = Math.min(expectedBytes, Math.max(verifiedBytes, frameBytes))
    args.setReceivedBytes(bytesBefore + advanced)
  }
  try {
    await fetchMobileWebBundlePackStream({
      client: args.client,
      buildId: args.buildId,
      entries: args.entries,
      stallMs: MOBILE_WEB_BUNDLE_WINDOW_STALL_MS,
      signal: args.signal,
      onActivity: () => {
        args.connection.lastWindowAt = Date.now()
      },
      onFrameBytes: (bytes) => {
        frameBytes += bytes
        syncProgressBytes()
      },
      onAssetVerified: (entry, verified) => {
        verifiedBytes += args.streamLength(entry)
        syncProgressBytes()
        args.onAssetVerified(entry, verified)
      }
    })
    args.setReceivedBytes(bytesBefore + expectedBytes)
    return true
  } catch (error) {
    if (!isPackStreamFallbackError(error)) {
      throw error
    }
    args.setReceivedBytes(bytesBefore)
    return false
  } finally {
    release()
  }
}

// Keep one entry per asset, largest first, and reserve one read even for an empty file.
function planAssetReads(
  entries: readonly MobileWebBundleAssetRead[],
  reader: MobileWebBundleWindowReader
): AssetReassembly[] {
  const assets = entries.map((entry) => {
    const byteLength = reader.streamLength(entry)
    return {
      entry,
      stream: { path: entry.path, byteLength },
      whole: null,
      outstandingWindows: Math.max(1, Math.ceil(byteLength / reader.windowBytes))
    }
  })
  return assets.sort((a, b) => b.stream.byteLength - a.stream.byteLength)
}

async function verifyReassembledAsset(
  entry: MobileWebBundleAssetRead,
  stream: Uint8Array<ArrayBuffer>,
  reader: MobileWebBundleWindowReader
): Promise<Uint8Array> {
  const whole = await reader.inflate(entry, stream)
  const { path, byteLength } = entry
  if (whole.byteLength !== byteLength) {
    throw new MobileWebBundleFetchError(
      whole.byteLength > byteLength ? 'asset-overlong' : 'asset-short',
      `bundle asset ${path} inflated to ${whole.byteLength} of ${byteLength} declared bytes`
    )
  }
  // Native: hashing in JS held the JS thread for seconds, and React's progress renders waited on it.
  const hashed = toHex(new Uint8Array(await digest(CryptoDigestAlgorithm.SHA256, whole)))
  if (hashed !== entry.sha256) {
    throw new MobileWebBundleFetchError(
      'asset-checksum-mismatch',
      `bundle asset ${entry.path} hashed ${hashed}, not ${entry.sha256}`
    )
  }
  return whole
}

/** Only the caller's abort surfaces as `fetch-stopped`; an internal stop rejects with the failure
 *  that caused it. */
function throwIfCallerAborted(caller: AbortSignal | undefined): void {
  if (caller?.aborted === true) {
    throw new MobileWebBundleFetchError('fetch-stopped', 'mobile web bundle fetch aborted')
  }
}

const toHex = (bytes: Uint8Array): string =>
  Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('')
