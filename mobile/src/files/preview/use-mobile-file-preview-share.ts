import { useCallback } from 'react'
import { useFocusEffect, useNavigation } from 'expo-router'
import { useMobileFileExplorerShare } from '../explorer/use-mobile-file-explorer-share'
import { mobileFileMediaMime } from '../media/mobile-file-media'
import { statMobileMediaTarget } from '../media/mobile-file-media-download'
import {
  refreshTerminalArtifactSourceAfterGrantFailure,
  type MobileTerminalArtifactPreviewSource
} from '../terminal-artifacts/mobile-terminal-artifact-grant-refresh'
import type { MobileFilePreviewRpcSender } from './mobile-file-preview-operations'

export type MobileFilePreviewShare = {
  busy: boolean
  failure: { message: string; retryable: boolean } | null
  cancel: () => void
  onPress: () => void
  savingVideo: boolean
  /** Null unless this is a video the phone can save. */
  saveVideo: ((onSaved: () => void) => void) | null
  /** Set after a failed video save, in place of sharing again. */
  retrySaveVideo: (() => void) | null
}

// iPadOS calls itself a Mac.
function isIosPage(): boolean {
  const device = globalThis.navigator
  return (
    /iP(ad|hone|od)/.test(device?.userAgent ?? '') ||
    (device?.platform === 'MacIntel' && device.maxTouchPoints > 1)
  )
}

/** A file outside every workspace, shared through the grant its preview holds. */
type GrantedPreview = {
  client: MobileFilePreviewRpcSender | null
  source: MobileTerminalArtifactPreviewSource
  onSourceRefreshed: (source: MobileTerminalArtifactPreviewSource) => void
}

// Grants lapse after ten idle minutes and on reconnect, long after the preview loaded.
async function renewGrant({ client, source, onSourceRefreshed }: GrantedPreview) {
  let current = source
  if (client) {
    // A failure is left for the download to report.
    await statMobileMediaTarget(
      client,
      { source: 'terminalArtifact', artifact: source },
      { failWhenDisconnected: true, timeoutMs: 30_000 },
      async (stale, refusal) => {
        const renewed = await refreshTerminalArtifactSourceAfterGrantFailure(client, stale, refusal)
        if (renewed) {
          current = renewed
          onSourceRefreshed(renewed)
        }
        return renewed
      }
    ).catch(() => {})
  }
  return {
    worktreeId: current.worktreeId,
    absolutePath: current.absolutePath,
    grantId: current.grantId
  }
}

export function useMobileFilePreviewShare(
  scope: string | null,
  worktreeId: string | undefined,
  name: string,
  /** The absolute path when `granted`. */
  relativePath: string,
  granted?: GrantedPreview
): MobileFilePreviewShare | null {
  const sharing = useMobileFileExplorerShare(scope, relativePath ? (worktreeId ?? '') : '')
  const cancel = sharing?.cancel
  const navigation = useNavigation()
  useFocusEffect(useCallback(() => cancel, [cancel]))
  if (!sharing || (granted && !sharing.shareGranted)) {
    return null
  }
  const mime = mobileFileMediaMime(relativePath)
  // Photos is not expected to take WebM, which would only show after the whole download.
  const canSave = mime?.startsWith('video/') && !(mime === 'video/webm' && isIosPage())
  // The gallery copy takes workspace files only.
  const save = canSave && !granted ? sharing.saveVideo : null
  const saveVideo = save
    ? (onSaved: () => void) => {
        if (navigation.isFocused()) {
          save({ name, relativePath }, onSaved)
        }
      }
    : null
  const onVideoSaved = sharing.failure?.onVideoSaved
  return {
    busy: sharing.sharing !== null,
    failure: sharing.failure,
    cancel: sharing.cancel,
    onPress: () => {
      if (!navigation.isFocused()) {
        return
      }
      if (granted) {
        sharing.shareGranted?.({ name, relativePath }, () => renewGrant(granted))
      } else {
        sharing.share({ name, relativePath })
      }
    },
    savingVideo: sharing.savingVideo,
    saveVideo,
    retrySaveVideo: saveVideo && onVideoSaved ? () => saveVideo(onVideoSaved) : null
  }
}
