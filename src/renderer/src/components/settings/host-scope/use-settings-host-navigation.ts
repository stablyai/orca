import { useCallback, useState } from 'react'
import type { SettingsNavigationTarget } from '@/components/settings/navigation/settings-navigation-types'
import type { RuntimeClientTarget } from '../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import { readPinnedSettingsHost, settingsHostFromValue } from './settings-host-pin'

/** A chat-scoped account view lasts only for this Settings visit. */
export function useSettingsHostNavigation(target: SettingsNavigationTarget | null) {
  const [pinnedHost, setPinnedHost] = useState(readPinnedSettingsHost)
  const [visit, setVisit] = useState<{
    choice: RuntimeClientTarget | null
    nativeAccounts: boolean
  }>(() => ({
    choice: settingsHostFromValue(pinnedHost),
    nativeAccounts: false
  }))
  const consumeSettingsNavigation = useCallback((next: SettingsNavigationTarget) => {
    setVisit((previous) => ({
      choice: next.hostScope ?? previous.choice,
      nativeAccounts: next.pane === 'accounts' && next.intent === 'native-accounts'
    }))
  }, [])
  const releaseNativeAccounts = useCallback(() => {
    // An earlier location write cannot clear a later chat-scoped visit.
    setVisit((previous) => (previous === visit ? { ...previous, nativeAccounts: false } : previous))
  }, [visit])
  const setSettingsHostChoice = useCallback((choice: RuntimeClientTarget) => {
    setVisit({ choice, nativeAccounts: false })
  }, [])
  // Pending navigation owns the first frame, before its effect clears the target.
  return {
    settingsHostPin: { value: pinnedHost, onChange: setPinnedHost },
    settingsHostChoice: target?.hostScope ?? visit.choice,
    nativeAccounts: target
      ? target.pane === 'accounts' && target.intent === 'native-accounts'
      : visit.nativeAccounts,
    consumeSettingsNavigation,
    releaseNativeAccounts,
    setSettingsHostChoice
  }
}
