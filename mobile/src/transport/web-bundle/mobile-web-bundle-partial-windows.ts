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
  // Frees everything held; a fetch still running for it then has nowhere to put its buffers.
  close(): void
}

// Long enough for a retry on a bad link; past it the memory matters more.
const PARTIAL_LIFETIME_MS = 10 * 60_000

// Stream length tells an asset's brotli copy from the asset itself.
function createMobileWebBundlePartialWindows(): MobileWebBundlePartialWindows {
  const held = new Map<
    string,
    { partial: MobileWebBundlePartialAsset; expiry: ReturnType<typeof setTimeout> }
  >()
  let closed = false
  const keyOf = (asset: MobileWebBundleAssetRead, streamLength: number, windowBytes: number) =>
    `${asset.sha256}:${String(streamLength)}:${String(windowBytes)}`
  // A timer left running would keep the buffer it was set for.
  const release = (key: string): MobileWebBundlePartialAsset | undefined => {
    const entry = held.get(key)
    clearTimeout(entry?.expiry)
    held.delete(key)
    return entry?.partial
  }
  return {
    take: (asset, streamLength, windowBytes) => release(keyOf(asset, streamLength, windowBytes)),
    put: (asset, windowBytes, partial) => {
      if (closed) {
        return
      }
      const key = keyOf(asset, partial.whole.byteLength, windowBytes)
      release(key)
      held.set(key, { partial, expiry: setTimeout(() => release(key), PARTIAL_LIFETIME_MS) })
    },
    close: () => {
      closed = true
      for (const key of held.keys()) {
        release(key)
      }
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
      held?.windows.close()
      const windows = createMobileWebBundlePartialWindows()
      hosts.set(hostKey, { buildId, windows })
      return windows
    },
    drop: (hostKey, buildId) => {
      if (buildId === undefined || hosts.get(hostKey)?.buildId === buildId) {
        hosts.get(hostKey)?.windows.close()
        hosts.delete(hostKey)
      }
    }
  }
}
