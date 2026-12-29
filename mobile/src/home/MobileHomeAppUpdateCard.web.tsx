import { useEffect, useSyncExternalStore } from 'react'
import { Alert } from 'react-native'
import { useMobileTranslation } from '../i18n/use-mobile-translation'
import { readPageComputers } from '../mobile-web-shell/bridge/app-page/page-computers'
import { AppUpdateCard } from './AppUpdateCard'

const never = (): (() => void) => () => {}

/** The app checks for its own update; the page offers what it found. */
export function MobileHomeAppUpdateCard(props: {
  hidden?: boolean
  onHeightChange?: (height: number) => void
}) {
  const { hidden = false, onHeightChange } = props
  const t = useMobileTranslation()
  const computers = readPageComputers()
  const version = useSyncExternalStore(
    computers?.onFacts ?? never,
    () => computers?.facts().update?.version ?? null
  )
  const shown = computers !== null && version !== null
  useEffect(() => {
    if (!shown) {
      onHeightChange?.(0)
    }
  }, [onHeightChange, shown])
  if (!shown || hidden) {
    return null
  }
  return (
    <AppUpdateCard
      onPress={() => {
        void computers
          .act({ action: 'open-update', version })
          .then((result) => result.done)
          .catch(() => false)
          .then((opened) => {
            if (!opened) {
              Alert.alert(
                t('settings.aboutScreen.openLinkFailed', 'Could not open the link. Try again.')
              )
            }
          })
      }}
      onDismiss={() => {
        void computers.act({ action: 'dismiss-update', version }).catch(() => undefined)
      }}
      onHeightChange={onHeightChange}
    />
  )
}
