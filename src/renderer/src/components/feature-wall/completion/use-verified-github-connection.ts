import { useEffect } from 'react'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { appStoreActions } from '@/store/actions'

export function useVerifiedGithubConnection(verifyOnVisit: boolean): boolean {
  const preflightStatus = useAppStoreKey('preflightStatus')
  const cached = preflightStatus?.gh.fromWslCache === true
  useEffect(() => {
    if (verifyOnVisit && cached) {
      void appStoreActions.refreshPreflightStatus({ force: true })
    }
  }, [verifyOnVisit, cached])
  return !cached && preflightStatus?.gh.installed === true && preflightStatus.gh.authenticated
}
