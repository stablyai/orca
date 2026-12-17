import { useEffect } from 'react'
import { delayUnlessAborted } from '../../../../../shared/concurrency/abort-aware-delay'
import { useAppStore } from '@/store'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { appStoreActions } from '@/store/actions'

export function useVerifiedGithubConnection(verifyReview: boolean, verifyTasks: boolean): boolean {
  const preflightStatus = useAppStoreKey('preflightStatus')
  const gh = preflightStatus?.gh
  const retryAt = gh?.authRetryAt
  const verifyGitlab = verifyTasks && preflightStatus?.glab?.fromWslCache === true
  const verifyGithub =
    (verifyReview || verifyTasks) && (gh?.fromWslCache === true || retryAt !== undefined)
  useEffect(() => {
    if (!verifyGithub && !verifyGitlab) {
      return
    }
    const controller = new AbortController()
    const verify = async (): Promise<void> => {
      if (retryAt && !verifyGitlab) {
        await delayUnlessAborted(Math.max(0, retryAt - Date.now()), controller.signal)
        if (
          controller.signal.aborted ||
          useAppStore.getState().preflightStatus !== preflightStatus
        ) {
          return
        }
      }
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
  }, [verifyGithub, verifyGitlab, retryAt, preflightStatus])
  return !gh?.fromWslCache && !retryAt && gh?.installed === true && gh.authenticated
}
