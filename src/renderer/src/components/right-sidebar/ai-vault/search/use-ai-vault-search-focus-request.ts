import { useEffect, useEffectEvent } from 'react'
import { useAppStore } from '@/store/index'
import { appStoreActions } from '@/store/actions'

/** Consume and clear Settings’ focus request once so remounts preserve the user’s position. */
export function useAiVaultSearchFocusRequest(onRequest: () => void): void {
  const requested = useAppStore((state) => state.aiVaultSearchFocusRequested)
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
