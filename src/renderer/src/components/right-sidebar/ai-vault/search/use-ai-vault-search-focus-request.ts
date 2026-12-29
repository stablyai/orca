import { useEffect, useEffectEvent } from 'react'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { appStoreActions } from '@/store/actions'

/** Consume and clear Settings’ focus request once so remounts preserve the user’s position. */
export function useAiVaultSearchFocusRequest(onRequest: () => void): void {
  const requested = useAppStoreKey('aiVaultSearchFocusRequested')
  const clearRequest = appStoreActions.clearAiVaultSearchFocusRequest
  const runRequest = useEffectEvent(onRequest)

  useEffect(() => {
    if (!requested) {
      return
    }
    runRequest()
    clearRequest()
  }, [clearRequest, requested])
}
