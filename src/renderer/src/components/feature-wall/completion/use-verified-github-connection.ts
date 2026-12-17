import { useEffect } from 'react'
import { delayUnlessAborted } from '../../../../../shared/concurrency/abort-aware-delay'
import { useAppStore } from '@/store'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { appStoreActions } from '@/store/actions'

export function useVerifiedGithubConnection(verifyOnVisit: boolean): boolean {
  const preflightStatus = useAppStoreKey('preflightStatus')
  const cached = preflightStatus?.gh.fromWslCache === true
  useEffect(() => {
    if (!verifyOnVisit || !cached) {
      return
    }
    const controller = new AbortController()
    const verify = async (): Promise<void> => {
      await appStoreActions.refreshPreflightStatus({ force: true })
      if (!useAppStore.getState().preflightStatusError) {
        return
      }
      await delayUnlessAborted(1000, controller.signal)
      const state = useAppStore.getState()
      if (
        !controller.signal.aborted &&
        state.preflightStatus === preflightStatus &&
        state.preflightStatusError
      ) {
        await appStoreActions.refreshPreflightStatus({ force: true })
      }
    }
    void verify()
    return () => controller.abort()
  }, [verifyOnVisit, cached, preflightStatus])
  const gh = preflightStatus?.gh
  return !cached && !gh?.authRateLimited && gh?.installed === true && gh.authenticated
}
