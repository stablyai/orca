import {
  MobileWebBundlePackEncoding,
  type MobileWebBundlePackCutRecord
} from '#shared/mobile-web-bundle/pack-stream-protocol'
import type { MobileWebBundlePartialWindows } from './mobile-web-bundle-partial-windows'
import type { MobileWebBundleAssetRead } from './mobile-web-bundle-reply-schemas'
import {
  windowSlotBytes,
  type MobileWebBundleWindowStream
} from './mobile-web-bundle-window-checks'
import type { MobileWebBundleWindowReader } from './mobile-web-bundle-window-reader'

export type AssetReassembly = {
  readonly entry: MobileWebBundleAssetRead
  readonly stream: MobileWebBundleWindowStream
  whole: Uint8Array<ArrayBuffer> | null
  // Offsets no worker has taken yet, and those whose bytes are already in `whole`.
  readonly unread: number[]
  readonly received: Set<number>
  outstandingWindows: number
}

// Page code before fonts and images, smallest first, so a short-lived link still finishes files to keep.
// An empty file still takes one read.
export function planAssetReads(
  entries: readonly MobileWebBundleAssetRead[],
  reader: MobileWebBundleWindowReader,
  partial?: MobileWebBundlePartialWindows
): AssetReassembly[] {
  const assets = entries.map((entry) => {
    const byteLength = reader.streamLength(entry)
    const left = partial?.take(entry, byteLength, reader.windowBytes)
    const received = left?.received ?? new Set<number>()
    const windows = Math.max(1, Math.ceil(byteLength / reader.windowBytes))
    const unread = Array.from({ length: windows }, (_, index) => index * reader.windowBytes).filter(
      (offset) => !received.has(offset)
    )
    return {
      entry,
      stream: { path: entry.path, byteLength },
      whole: left?.whole ?? null,
      unread,
      received,
      outstandingWindows: unread.length
    }
  })
  return assets.sort(
    (a, b) =>
      Number(isFontOrImage(a.entry)) - Number(isFontOrImage(b.entry)) ||
      a.stream.byteLength - b.stream.byteLength
  )
}

const isFontOrImage = ({ contentType }: MobileWebBundleAssetRead): boolean =>
  /^(?:font|image)\//.test(contentType)

// Turns the front of a cut pack record into windows, when it carries the same stream the reader does.
export function holdCutRecord(
  asset: AssetReassembly,
  record: MobileWebBundlePackCutRecord,
  reader: MobileWebBundleWindowReader
): void {
  if (
    record.encoding === MobileWebBundlePackEncoding.Gzip ||
    record.wireBytes.byteLength !== asset.stream.byteLength
  ) {
    return
  }
  const held = Math.floor(record.written / reader.windowBytes)
  for (const offset of asset.unread.splice(0, held)) {
    asset.received.add(offset)
  }
  asset.outstandingWindows = asset.unread.length
  asset.whole = record.wireBytes
}

export function resumedBytes(asset: AssetReassembly, reader: MobileWebBundleWindowReader): number {
  return [...asset.received].reduce(
    (sum, offset) => sum + windowSlotBytes(asset.stream, offset, reader.windowBytes),
    0
  )
}

export function keepPartialAssets(
  started: readonly AssetReassembly[],
  reader: MobileWebBundleWindowReader,
  partial: MobileWebBundlePartialWindows | undefined
): void {
  for (const { entry, whole, received, outstandingWindows } of started) {
    // A whole asset was verified or refused, so only unfinished ones are worth handing on.
    if (whole !== null && received.size > 0 && outstandingWindows > 0) {
      partial?.put(entry, reader.windowBytes, { whole, received })
    }
  }
}
