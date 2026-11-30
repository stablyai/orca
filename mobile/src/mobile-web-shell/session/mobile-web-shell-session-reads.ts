import { mobileWebBundleStreamBytes } from '../../transport/web-bundle/mobile-web-bundle-window-reader'
import { mobileWebBundleManifestRead } from '../../transport/web-bundle/mobile-web-bundle-operations'
import {
  shellDownloadedAssets,
  type MobileWebBundleManifestRead,
  type MobileWebBundleManifestReply
} from '../../transport/web-bundle/mobile-web-bundle-reply-schemas'
import type { MobileWebBundleCompatManifest } from '../../transport/web-bundle/mobile-web-bundle-compat'
import { runRpcOperation } from '../../transport/rpc/rpc-operation'
import type { RpcClient } from '../../transport/rpc/rpc-client-contract'
import type { GenerationStore } from '../generations/generation-store'
import { generationDirectoryPath } from '../generations/generation-store-file-system'
import type {
  MobileWebShellEffectTag,
  MobileWebShellSessionEvent
} from './mobile-web-shell-session-contract'
import {
  updateFailureCauseOf,
  type MobileWebShellUpdateFailureCause
} from '../update-recovery/mobile-web-shell-update-failure'

function compatOf(manifest: MobileWebBundleManifestRead): MobileWebBundleCompatManifest {
  return {
    schemaVersion: manifest.schemaVersion,
    runtimeProtocolVersion: manifest.runtimeProtocolVersion,
    minCompatibleRuntimeProtocolVersion: manifest.minCompatibleRuntimeProtocolVersion,
    pageVersion: manifest.pageVersion
  }
}

type CacheRead = Pick<
  Extract<MobileWebShellSessionEvent, { type: 'cache-read' }>,
  'generation' | 'incident' | 'resolution'
>

// Unreadable is not corrupt: leave cache intact and let connectivity decide download versus offline failure.
const UNRESOLVED_CACHE_READ: CacheRead = {
  generation: null,
  incident: null,
  resolution: 'unresolved'
}

export async function openCache(store: GenerationStore, hostId: string): Promise<CacheRead> {
  try {
    const read = await store.readShellGeneration(hostId)
    if (read.resolution === 'unresolved') {
      return UNRESOLVED_CACHE_READ
    }
    const active = read.active
    return {
      resolution: 'resolved',
      incident: read.incident,
      generation:
        active === null
          ? null
          : {
              buildId: active.buildId,
              directory: generationDirectoryPath(active.directory),
              totalBytes: active.manifest.totalBytes,
              routes: active.manifest.routes,
              compat: compatOf(active.manifest)
            }
    }
  } catch {
    return UNRESOLVED_CACHE_READ
  }
}

export const NO_CONNECTION: MobileWebShellUpdateFailureCause = {
  reason: 'no-connection',
  hostCode: null
}
export const UNRECOGNISED: MobileWebShellUpdateFailureCause = {
  reason: 'unrecognised-error',
  hostCode: null
}
export const CACHE_WRITE_FAILED: MobileWebShellUpdateFailureCause = {
  reason: 'cache-write-failed',
  hostCode: null
}

// Keep the reply before reporting it: the download the report starts reads windows from it instead of asking again.
// Only a still-current reply is kept, so a late one cannot replace a later flow's or check's.
export async function readManifest(
  client: RpcClient | null,
  tag: MobileWebShellEffectTag,
  send: (event: MobileWebShellSessionEvent) => void,
  keep: (opened: MobileWebBundleManifestReply) => void,
  isCurrent: () => boolean
): Promise<void> {
  if (client === null) {
    send({ type: 'download-failed', ...tag, cause: NO_CONNECTION })
    return
  }
  let opened: MobileWebBundleManifestReply
  try {
    opened = await runRpcOperation(client, mobileWebBundleManifestRead, null)
  } catch (error) {
    send({ type: 'download-failed', ...tag, cause: updateFailureCauseOf(error) })
    return
  }
  const manifest = opened.manifest
  if (isCurrent()) {
    keep(opened)
  }
  send({
    type: 'manifest-read',
    ...tag,
    manifest: {
      ...compatOf(manifest),
      buildId: manifest.buildId,
      // What this shell downloads: wire bytes, without the catalog chunks it skips.
      totalBytes: mobileWebBundleStreamBytes(opened),
      totalAssets: shellDownloadedAssets(manifest).length,
      routes: manifest.routes
    }
  })
}
