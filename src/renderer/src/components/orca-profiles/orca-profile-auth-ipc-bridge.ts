import { useAppStore } from '../../store'
import { toast } from 'sonner'
import { translate } from '../../i18n/i18n'

const PROFILE_SWITCH_WARNING_KEY = 'orca-profile-switch-warning'

export function registerOrcaProfileAuthIpcBridge(unsubs: (() => void)[]): void {
  const api = window.api.orcaProfiles
  if (typeof api?.onAuthStatusChanged === 'function') {
    unsubs.push(
      api.onAuthStatusChanged(() => {
        void useAppStore.getState().fetchOrcaProfileAuthStatus()
      })
    )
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

export function registerOrcaProfileSwitchIpcBridge(unsubs: (() => void)[]): void {
  try {
    if (window.sessionStorage.getItem(PROFILE_SWITCH_WARNING_KEY) === '1') {
      window.sessionStorage.removeItem(PROFILE_SWITCH_WARNING_KEY)
      toast.warning(
        translate(
          'orcaProfiles.switcher.servicesWarning',
          'Profile switched. Restart Orca to finish applying profile settings.'
        )
      )
    }
  } catch (error) {
    console.warn('[profile-swap] Could not read the profile completion notice:', error)
  }
  const api = window.api.orcaProfiles
  if (typeof api?.onProfileSwitched === 'function') {
    unsubs.push(
      api.onProfileSwitched((warning) => {
        try {
          if (warning) {
            window.sessionStorage.setItem(PROFILE_SWITCH_WARNING_KEY, '1')
          }
        } catch (error) {
          console.warn('[profile-swap] Could not retain the profile completion notice:', error)
        } finally {
          window.location.reload()
        }
      })
    )
  }
}
