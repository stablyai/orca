import { useCallback, useEffect } from 'react'
import { useFocusEffect, useNavigation } from 'expo-router'
import { onPageAppInactive } from '../../mobile-web-shell/bridge/page-lifecycle/bridge-app-inactive'
import { useMobileFileExplorerShare } from '../explorer/use-mobile-file-explorer-share'

export type MobileFilePreviewShare = {
  busy: boolean
  failure: { message: string; retryable: boolean } | null
  cancel: () => void
  onPress: () => void
}

export function useMobileFilePreviewShare(
  scope: string | null,
  worktreeId: string | undefined,
  name: string,
  relativePath: string
): MobileFilePreviewShare | null {
  const sharing = useMobileFileExplorerShare(scope, relativePath ? (worktreeId ?? '') : '')
  const cancel = sharing?.cancel
  const navigation = useNavigation()
  useFocusEffect(useCallback(() => cancel, [cancel]))
  useEffect(() => (cancel ? onPageAppInactive(cancel) : undefined), [cancel])
  if (!sharing) {
    return null
  }
  return {
    busy: sharing.sharing !== null,
    failure: sharing.failure,
    cancel: sharing.cancel,
    onPress: () => {
      if (navigation.isFocused()) {
        sharing.share({ name, relativePath })
      }
    }
  }
}
