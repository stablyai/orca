import type { RpcClient } from '../../transport/rpc/rpc-client-contract'
import {
  MobileMediaChangedError,
  MobileMediaEmptyError,
  MobileMediaHostOutdatedError,
  MobileMediaLinkExpiredError,
  MobileMediaTooLargeError
} from '../../files/media/mobile-file-media-download-errors'
import type {
  MobileMediaDownloadOptions,
  MobileMediaDownloadTarget
} from '../../files/media/mobile-file-media-download'
import {
  refreshTerminalArtifactSourceAfterGrantFailure,
  type MobileTerminalArtifactPreviewSource
} from '../../files/terminal-artifacts/mobile-terminal-artifact-grant-refresh'
import {
  BridgeNativeVerbRefusedError,
  type BridgeNativeRefusalCode
} from '../../mobile-web-shell/host-bridge/bridge-host-errors'
import type { HostFileRequest } from './native-host-file-handoff'

// Typed download failures become codes, since the page shows its own copy per code.
export function hostFileRefusal(
  error: unknown,
  outdatedHostCode: BridgeNativeRefusalCode
): unknown {
  if (error instanceof MobileMediaHostOutdatedError) {
    return new BridgeNativeVerbRefusedError(outdatedHostCode, error.message)
  }
  if (error instanceof MobileMediaTooLargeError) {
    return new BridgeNativeVerbRefusedError('native_media_too_large', error.message)
  }
  if (error instanceof MobileMediaChangedError) {
    return new BridgeNativeVerbRefusedError('native_file_changed', error.message)
  }
  if (error instanceof MobileMediaLinkExpiredError) {
    return new BridgeNativeVerbRefusedError('native_file_link_expired', error.message)
  }
  if (error instanceof MobileMediaEmptyError) {
    return new BridgeNativeVerbRefusedError('native_file_empty', error.message)
  }
  return error
}

/** Turns a workspace or outside-the-workspace request into what the downloader reads, keyed for the staged-file cache. */
export function createHostFileDownloadTargets() {
  // The page keeps sending the grant it was given; reuse the one this shell renewed for it instead of failing again first.
  let renewedGrant: {
    key: string
    pageGrantId: string
    source: MobileTerminalArtifactPreviewSource
  } | null = null
  return {
    resolve(
      request: Exclude<HostFileRequest, { attachmentPath: string }>,
      client: RpcClient,
      isCurrent: () => boolean
    ): {
      target: MobileMediaDownloadTarget
      key: string
      refreshTerminalArtifactSource?: MobileMediaDownloadOptions['refreshTerminalArtifactSource']
    } {
      const executionHost = request.executionHost ?? ''
      if (!('terminalArtifact' in request)) {
        const { worktreeId, relativePath } = request
        return {
          target: { worktreeId, relativePath },
          key: JSON.stringify([worktreeId, relativePath, executionHost])
        }
      }
      const file = request.terminalArtifact
      // Grant ids rotate, so the cache key names the file without one.
      const key = JSON.stringify([
        'terminalArtifact',
        file.worktreeId,
        file.absolutePath,
        executionHost
      ])
      const artifact =
        renewedGrant?.key === key && renewedGrant.pageGrantId === file.grantId
          ? renewedGrant.source
          : { source: 'terminalArtifact' as const, ...file }
      return {
        target: { source: 'terminalArtifact', artifact },
        key,
        refreshTerminalArtifactSource: async (source, refusal, signal) => {
          const refreshed = await refreshTerminalArtifactSourceAfterGrantFailure(
            client,
            source,
            refusal,
            { isCurrent, signal, throwWhenHostUnavailable: true }
          )
          if (refreshed) {
            renewedGrant = { key, pageGrantId: file.grantId, source: refreshed }
          }
          return refreshed
        }
      }
    }
  }
}
