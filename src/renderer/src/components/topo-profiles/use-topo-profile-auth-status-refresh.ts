import { useEffect } from 'react'
import { appStoreActions } from '@/store/actions'

/** Refresh cached auth on surface mount so post-launch revocation appears; retain the cached display while fetching. */
<<<<<<< HEAD:src/renderer/src/components/topo-profiles/use-topo-profile-auth-status-refresh.ts
export function useTopoProfileAuthStatusRefresh(): void {
  const fetchAuthStatus = useAppStore((state) => state.fetchTopoProfileAuthStatus)
=======
export function useOrcaProfileAuthStatusRefresh(): void {
  const fetchAuthStatus = appStoreActions.fetchOrcaProfileAuthStatus
>>>>>>> f3ba9f737172b9425c9da3a11b6c4c86387aad32:src/renderer/src/components/orca-profiles/use-orca-profile-auth-status-refresh.ts
  useEffect(() => {
    void fetchAuthStatus()
  }, [fetchAuthStatus])
}
