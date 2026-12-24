import type { MobileFilePreviewSource } from './mobile-file-preview-request'
import { useCallback } from 'react'
import { useFocusEffect, useNavigation } from 'expo-router'
import { useMobileFileExplorerShare } from '../explorer/use-mobile-file-explorer-share'

export type MobileFilePreviewShare = {
  busy: boolean
  failure: { message: string; retryable: boolean } | null
  cancel: () => void
  onPress: () => void
}

export function useMobileFilePreviewShare(
  scope: string | null,
  source: MobileFilePreviewSource | null,
  name: string
): MobileFilePreviewShare | null {
  const artifact = source?.source === 'terminalArtifact' ? source : undefined
  const path = source?.source === 'worktree' ? source.relativePath : artifact?.absolutePath
  const sharing = useMobileFileExplorerShare(scope, source?.worktreeId ?? '')
  const cancel = sharing?.cancel
  const navigation = useNavigation()
  useFocusEffect(useCallback(() => cancel, [cancel]))
  if (!sharing || !path || (artifact && (!sharing.canShareArtifactZips || !/\.zip$/i.test(path)))) {
    return null
  }
  return {
    busy: sharing.sharing !== null,
    failure: sharing.failure,
    cancel: sharing.cancel,
    onPress: () => {
      if (navigation.isFocused()) {
        sharing.share(
          artifact
            ? { name, absolutePath: artifact.absolutePath, grantId: artifact.grantId }
            : { name, relativePath: path }
        )
      }
    }
  }
}
