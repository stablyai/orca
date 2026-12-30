import { useEffect } from 'react'
import { Alert } from 'react-native'
import { appUpdateDismissKey, undismissedAppUpdate } from '../app-update/app-update-checker'
import {
  appUpdateChecker,
  isRetiredGithubAndroidApp,
  openAppUpdate,
  useAppUpdateState
} from '../app-update/app-update-runtime'
import { useMobileTranslation } from '../i18n/use-mobile-translation'
import { useSentWorkspaces } from '../new-workspace/sent/sent-workspaces'
import { AppUpdateCard } from './AppUpdateCard'

export function MobileHomeAppUpdateCard(props: {
  hidden?: boolean
  onHeightChange?: (height: number) => void
}) {
  const { hidden = false, onHeightChange } = props
  const t = useMobileTranslation()
  const available = undismissedAppUpdate(useAppUpdateState())
  // Sent workspace cards share the bottom slot above the search bar.
  const hasSentWorkspaces = useSentWorkspaces().length > 0
  // The Play move card takes its place on the retired GitHub app.
  const shown = available !== null && !isRetiredGithubAndroidApp
  useEffect(() => {
    if (!shown) {
      onHeightChange?.(0)
    }
  }, [onHeightChange, shown])
  if (!shown || hidden || hasSentWorkspaces) {
    return null
  }
  const dismissKey = appUpdateDismissKey(available)
  return (
    <AppUpdateCard
      key={dismissKey}
      onPress={() => {
        void openAppUpdate(available.url).then((opened) => {
          if (!opened) {
            Alert.alert(
              t('settings.aboutScreen.openLinkFailed', 'Could not open the link. Try again.')
            )
          }
        })
      }}
      onDismiss={() => appUpdateChecker.dismiss(dismissKey)}
      onHeightChange={onHeightChange}
    />
  )
}
