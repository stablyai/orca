import { useEffect } from 'react'
import { appStoreActions } from '@/store/actions'

/** Re-read auth on surface mount unless a read just landed; retain the cached display while fetching. */
export function useOrcaProfileAuthStatusRefresh(): void {
  const fetchAuthStatus = appStoreActions.fetchOrcaProfileAuthStatus
  useEffect(() => {
    void fetchAuthStatus('mount')
  }, [fetchAuthStatus])
}
