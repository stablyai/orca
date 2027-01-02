import type { ActiveGeneration } from '../generations/generation-store'
import { generationDirectoryPath } from '../generations/generation-store-file-system'
import type { MobileWebBundleCompatManifest } from '../../transport/web-bundle/mobile-web-bundle-compat'
import type { MobileWebBundleManifestRead } from '../../transport/web-bundle/mobile-web-bundle-reply-schemas'
import type { CachedGeneration } from './mobile-web-shell-session-contract'

export function compatOf(manifest: MobileWebBundleManifestRead): MobileWebBundleCompatManifest {
  return {
    schemaVersion: manifest.schemaVersion,
    runtimeProtocolVersion: manifest.runtimeProtocolVersion,
    minCompatibleRuntimeProtocolVersion: manifest.minCompatibleRuntimeProtocolVersion,
    pageVersion: manifest.pageVersion,
    ...(manifest.desktopVersion === undefined ? {} : { desktopVersion: manifest.desktopVersion })
  }
}

export function cachedGenerationOf(active: ActiveGeneration): CachedGeneration {
  return {
    buildId: active.buildId,
    directory: generationDirectoryPath(active.directory),
    totalBytes: active.manifest.totalBytes,
    routes: active.manifest.routes,
    compat: compatOf(active.manifest)
  }
}
