import type { MobileWebBundleAssetRead } from './mobile-web-bundle-reply-schemas'

export type MobileWebBundlePartialAsset = {
  readonly whole: Uint8Array<ArrayBuffer>
  readonly received: Set<number>
}

export type MobileWebBundlePartialWindows = {
  // Hands the buffer over, so two fetches of one build never write the same one.
  take(
    asset: MobileWebBundleAssetRead,
    streamLength: number,
    windowBytes: number
  ): MobileWebBundlePartialAsset | undefined
  put(
    asset: MobileWebBundleAssetRead,
    windowBytes: number,
    partial: MobileWebBundlePartialAsset
  ): void
}

// Stream length tells an asset's brotli copy from the asset itself.
function createMobileWebBundlePartialWindows(): MobileWebBundlePartialWindows {
  const held = new Map<string, MobileWebBundlePartialAsset>()
  const keyOf = (asset: MobileWebBundleAssetRead, streamLength: number, windowBytes: number) =>
    `${asset.sha256}:${String(streamLength)}:${String(windowBytes)}`
  return {
    take: (asset, streamLength, windowBytes) => {
      const key = keyOf(asset, streamLength, windowBytes)
      const partial = held.get(key)
      held.delete(key)
      return partial
    },
    put: (asset, windowBytes, partial) => {
      held.set(keyOf(asset, partial.whole.byteLength, windowBytes), partial)
    }
  }
}

export type HostPartialWindows = {
  of(hostKey: string, buildId: string): MobileWebBundlePartialWindows
  drop(hostKey: string, buildId?: string): void
}

// Unfinished assets of the build each host last fetched; memory only, so an app kill refetches them.
export function createHostPartialWindows(): HostPartialWindows {
  const hosts = new Map<string, { buildId: string; windows: MobileWebBundlePartialWindows }>()
  return {
    of: (hostKey, buildId) => {
      const held = hosts.get(hostKey)
      if (held?.buildId === buildId) {
        return held.windows
      }
      const windows = createMobileWebBundlePartialWindows()
      hosts.set(hostKey, { buildId, windows })
      return windows
    },
    drop: (hostKey, buildId) => {
      if (buildId === undefined || hosts.get(hostKey)?.buildId === buildId) {
        hosts.delete(hostKey)
      }
    }
  }
}
