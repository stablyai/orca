import { useSyncExternalStore } from 'react'
import { readPageComputers } from '../mobile-web-shell/bridge/app-page/page-computers'
import { AppUpdateCard } from './AppUpdateCard'

const never = (): (() => void) => () => {}

/** The app checks for its own update; the page offers what it found. */
export function MobileHomeAppUpdateCard() {
  const computers = readPageComputers()
  const version = useSyncExternalStore(
    computers?.onFacts ?? never,
    () => computers?.facts().update?.version ?? null
  )
  if (computers === null || version === null) {
    return null
  }
  const act = (action: 'open-update' | 'dismiss-update') => () =>
    void computers.act({ action, version }).catch(() => undefined)
  return (
    <AppUpdateCard
      version={version}
      onPress={act('open-update')}
      onDismiss={act('dismiss-update')}
    />
  )
}
