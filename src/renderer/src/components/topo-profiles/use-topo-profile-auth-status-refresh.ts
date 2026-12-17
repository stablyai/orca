import { useEffect } from 'react'
import { appStoreActions } from '@/store/actions'

/** Re-read auth on surface mount unless a read just landed; retain the cached display while fetching. */
export function useTopoProfileAuthStatusRefresh(): void {
  const fetchAuthStatus = appStoreActions.fetchTopoProfileAuthStatus
  useEffect(() => {
    void fetchAuthStatus('mount')
  }, [fetchAuthStatus])
}
