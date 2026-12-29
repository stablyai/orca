import { isGhAuthUnconfirmed } from '#shared/github/accounts/gh-preflight-auth'
import { useEffect, useRef } from 'react'
import { delayUnlessAborted } from '../../../../../shared/concurrency/abort-aware-delay'
import { useAppStore } from '@/store'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { appStoreActions } from '@/store/actions'

export function useVerifiedGithubConnection(verifyReview: boolean, verifyTasks: boolean): boolean {
  const preflightStatus = useAppStoreKey('preflightStatus')
  const contextKey = useAppStoreKey('preflightStatusContextKey')
  const gh = preflightStatus?.gh
  const unconfirmed = isGhAuthUnconfirmed(gh)
  const retryAt = gh?.authRetryAt
  const verifyGitlab = verifyTasks && preflightStatus?.glab?.fromWslCache === true
  const verifyGithub =
    (verifyReview || verifyTasks) && (gh?.fromWslCache === true || retryAt !== undefined)
  const timedOut =
    ((verifyReview || verifyTasks) && gh?.authTimedOut === true) ||
    (verifyTasks && preflightStatus?.glab?.authTimedOut === true)
  const retriedTimeout = useRef(false)
  // Retry on step activation, not on each new copy of the same provisional result.
  useEffect(() => {
    if (contextKey !== null && unconfirmed && (verifyReview || verifyTasks)) {
      void appStoreActions.refreshPreflightStatus({
        force: true,
        retryUnconfirmedGhFor: contextKey
      })
    }
  }, [contextKey, unconfirmed, verifyReview, verifyTasks])

  useEffect(() => {
    if (!timedOut) {
      retriedTimeout.current = false
    }
    const retryTimeout = timedOut && !retriedTimeout.current
    if (!verifyGithub && !verifyGitlab && !retryTimeout) {
      return
    }
    const controller = new AbortController()
    const verify = async (): Promise<void> => {
      const githubWait = retryAt && !verifyGitlab ? Math.max(0, retryAt - Date.now()) : 0
      const waitMs = retryTimeout ? Math.min(1000, githubWait || 1000) : githubWait
      if (waitMs > 0) {
        await delayUnlessAborted(waitMs, controller.signal)
        if (
          controller.signal.aborted ||
          useAppStore.getState().preflightStatus !== preflightStatus
        ) {
          return
        }
      }
      if (retryTimeout) {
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
  return !gh?.fromWslCache && !unconfirmed && !retryAt && gh?.installed === true && gh.authenticated
}
