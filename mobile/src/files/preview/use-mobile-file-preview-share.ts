import { useCallback } from 'react'
import { useFocusEffect, useNavigation } from 'expo-router'
import { useMobileFileExplorerShare } from '../explorer/use-mobile-file-explorer-share'
import { mobileFileMediaMime } from '../media/mobile-file-media'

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

export function useMobileFilePreviewShare(
  scope: string | null,
  worktreeId: string | undefined,
  name: string,
  relativePath: string,
  onVideoAbandoned?: () => void
): MobileFilePreviewShare | null {
  const sharing = useMobileFileExplorerShare(
    scope,
    relativePath ? (worktreeId ?? '') : '',
    undefined,
    onVideoAbandoned
  )
  const cancel = sharing?.cancel
  const navigation = useNavigation()
  useFocusEffect(useCallback(() => cancel, [cancel]))
  if (!sharing) {
    return null
  }
  const mime = mobileFileMediaMime(relativePath)
  // Photos is not expected to take WebM, which would only show after the whole download.
  const canSave = mime?.startsWith('video/') && !(mime === 'video/webm' && isIosPage())
  const save = canSave ? sharing.saveVideo : null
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
      if (navigation.isFocused()) {
        sharing.share({ name, relativePath })
      }
    },
    savingVideo: sharing.savingVideo,
    saveVideo,
    retrySaveVideo: saveVideo && onVideoSaved ? () => saveVideo(onVideoSaved) : null
  }
}
