import { useCallback } from 'react'
import type { useRouter } from 'expo-router'
import { newWorkspaceOverlayHref } from './new-workspace-overlay-route'

/** Opens the app's launcher over a computer's screens; false where only the page's own is there. */
export function useNativeLauncher(
  router: Pick<ReturnType<typeof useRouter>, 'push'>
): (hostId: string) => boolean {
  return useCallback(
    (hostId) => {
      router.push(newWorkspaceOverlayHref([hostId], { overHost: true }))
      return true
    },
    [router]
  )
}
