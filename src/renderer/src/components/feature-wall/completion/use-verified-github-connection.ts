import { useEffect, useRef } from 'react'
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
  const timedOut =
    ((verifyReview || verifyTasks) && gh?.authTimedOut === true) ||
    (verifyTasks && preflightStatus?.glab?.authTimedOut === true)
  const retriedTimeout = useRef(false)
  useEffect(() => {
    if (!timedOut) {
      retriedTimeout.current = false
    }
    if (!verifyGithub && !verifyGitlab && (!timedOut || retriedTimeout.current)) {
      return
    }
    const controller = new AbortController()
    const verify = async (): Promise<void> => {
      const waitMs =
        retryAt && !verifyGitlab ? Math.max(0, retryAt - Date.now()) : timedOut ? 1000 : 0
      if (waitMs > 0) {
        await delayUnlessAborted(waitMs, controller.signal)
        if (
          controller.signal.aborted ||
          useAppStore.getState().preflightStatus !== preflightStatus
        ) {
          return
        }
      }
      if (timedOut) {
        retriedTimeout.current = true
      }
      await appStoreActions.refreshPreflightStatus({ force: true })
      if (timedOut || !useAppStore.getState().preflightStatusError) {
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
  }, [verifyGithub, verifyGitlab, retryAt, timedOut, preflightStatus])
  return !gh?.fromWslCache && !retryAt && gh?.installed === true && gh.authenticated
}
