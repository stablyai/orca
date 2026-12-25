import { toast } from 'sonner'
import { useAppStore } from '../../store'
import { appStoreActions } from '../../store/actions'
import { SIGN_IN_FAILED_TOAST_ID } from '../../store/slices/orca-profiles/orca-sign-in-failed-toast-id'
import { subscribeAppStoreKeys } from '../../store/use-app-store-keys'

export function registerOrcaProfileAuthIpcBridge(unsubs: (() => void)[]): void {
  const api = window.api.orcaProfiles
  let wasConnected = useAppStore.getState().orcaProfileAuthStatus?.state === 'connected'
  unsubs.push(
    subscribeAppStoreKeys(['orcaProfileAuthStatus'], () => {
      const connected = useAppStore.getState().orcaProfileAuthStatus?.state === 'connected'
      // Why: the failed sign-in toast has no timeout, so any route that signs in must clear it.
      if (connected && !wasConnected) {
        toast.dismiss(SIGN_IN_FAILED_TOAST_ID)
      }
      wasConnected = connected
    })
  )
  if (typeof api?.onAuthStatusChanged === 'function') {
    const refresh = (): void => {
      void appStoreActions.fetchOrcaProfileAuthStatus()
    }
    unsubs.push(api.onAuthStatusChanged(refresh))
    // A startup read can miss a sign-out while this bridge is loading.
    refresh()
  }
  if (typeof api?.onSignInProgressChanged === 'function') {
    // Why: a sign-in can already be in flight when this window loads; a later event or teardown wins.
    let ignoreSnapshot = false
    const unsubscribe = api.onSignInProgressChanged((progress) => {
      ignoreSnapshot = true
      useAppStore.setState({ orcaProfileSignInProgress: progress })
    })
    unsubs.push(() => {
      ignoreSnapshot = true
      unsubscribe()
    })
    void Promise.resolve()
      .then(() => api.signInProgress())
      .then((progress) => {
        if (!ignoreSnapshot) {
          useAppStore.setState({ orcaProfileSignInProgress: progress ?? null })
        }
      })
      .catch(() => {})
  }
}
