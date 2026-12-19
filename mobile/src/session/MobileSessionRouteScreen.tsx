import { MobileSessionSurface } from './MobileSessionSurface'
import { useMobileSessionController } from './use-mobile-session-controller'
import { StyleSheet, View } from 'react-native'
import { MobileStateView } from '../components/feedback/MobileStateView'
import { useMobileTranslation } from '../i18n/use-mobile-translation'
import { stylesSheet } from './mobile-session-styles'
import { useThemedStyles } from '../theme/themed-styles'
import { SessionShellRequestScope } from './session-shell-request'

// Keep the screen importable by the page; native route modules mount the shell.
export function MobileSessionRouteScreen() {
  return (
    <SessionShellRequestScope>
      <MobileSessionRouteContent />
    </SessionShellRequestScope>
  )
}

function MobileSessionRouteContent() {
  const styles = useThemedStyles(stylesSheet)
  const t = useMobileTranslation()
  const controller = useMobileSessionController()
  if (controller.itemFailure) {
    return (
      <View style={styles.container}>
        <MobileStateView title={controller.itemFailure} />
      </View>
    )
  }
  // Readiness stays true on refocus so returning from Settings preserves mounted panes.
  if (
    !controller.terminalPreferencesReady ||
    !controller.accessoryPreferencesReady ||
    !controller.nativeChatController.sessionViewReady
  ) {
    return (
      <View style={styles.container}>
        <MobileStateView
          loading
          title={
            controller.itemOnly
              ? t('session.routeScreen.openingItem', 'Opening item')
              : t('session.routeScreen.openingWorkspace', 'Opening workspace')
          }
        />
      </View>
    )
  }
  return (
    <>
      <MobileSessionSurface controller={controller} />
      {/* Opened only for an item, the bot's chat stays under a loading screen until the item covers it. */}
      {controller.coverBot ? (
        <View style={[styles.container, StyleSheet.absoluteFill]}>
          <MobileStateView loading title={t('session.routeScreen.openingItem', 'Opening item')} />
        </View>
      ) : null}
    </>
  )
}
