import type { NodeRuntimeTarget } from '../../../shared/node-runtime/node-runtime-pin'
import {
  materializeNodeRuntimeArchive,
  nodeRuntimeArchiveCachePath,
  type RuntimeDownload
} from '../../node-runtime/pinned-runtime-materializer'

/** WSL only: bounded Node runtime downloads. SSH passes none and keeps the default timing. */
export type NodeRuntimeDownloadBudget = {
  desktopConnectTimeoutMs: number
  hostConnectTimeoutSeconds: number
  /** The archive being fetched, by this computer or else by the host; null once that ends. */
  onDownload?: (download: RuntimeDownload | null) => void
}

/** How a deploy acquires the pinned Node archive, and what it names when every download fails. */
export function orcadNodeRuntimeInstallOptions(
  target: NodeRuntimeTarget,
  runtimeCacheRoot: string,
  input: { signal?: AbortSignal; nodeRuntimeDownload?: NodeRuntimeDownloadBudget }
) {
  const onDownload = input.nodeRuntimeDownload?.onDownload
  return {
    nodeRuntimeArchive: async () => {
      try {
        const archive = await materializeNodeRuntimeArchive(target, runtimeCacheRoot, {
          signal: input.signal,
          connectTimeoutMs: input.nodeRuntimeDownload?.desktopConnectTimeoutMs,
          onDownload
        })
        onDownload?.(null)
        return archive
      } catch (error) {
        // The host downloads it next, and reports no size.
        onDownload?.({ totalBytes: null })
        throw error
      }
    },
    onHostNodeDownloadEnd: () => onDownload?.(null),
    nodeRuntimeOfflineArchivePath: nodeRuntimeArchiveCachePath(target, runtimeCacheRoot),
    nodeRuntimeHostConnectTimeoutSeconds: input.nodeRuntimeDownload?.hostConnectTimeoutSeconds
  }
}
