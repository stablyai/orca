import { useEffect } from 'react'
import { appStoreActions } from '@/store/actions'
import { useAppStoreKey } from '@/store/use-app-store-keys'

export function useManagedAuthStatus() {
  const authStatus = useAppStoreKey('topoProfileAuthStatus')
  const authStatusError = useAppStoreKey('topoProfileAuthStatusError')
  const retrying = useAppStoreKey('topoProfileAuthStatusLoading')

  useEffect(() => {
    if (authStatus === null && !authStatusError) {
      void appStoreActions.fetchTopoProfileAuthStatus('initial')
    }
  }, [authStatus, authStatusError])

  return {
    authStatus,
    authStatusError,
    retrying,
    retry: () => {
      void appStoreActions.fetchTopoProfileAuthStatus('retry')
    }
  }
}
