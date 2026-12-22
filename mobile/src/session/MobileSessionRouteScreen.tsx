import { useEffect } from 'react'
import { MobileSessionSurface } from './MobileSessionSurface'
import { useMobileSessionController } from './use-mobile-session-controller'
import { StyleSheet, View } from 'react-native'
import { MobileStateView } from '../components/feedback/MobileStateView'
import { useMobileTranslation } from '../i18n/use-mobile-translation'
import { useAccessibilityAnnouncer } from '../platform/accessibility/accessibility-announcer'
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
  const announce = useAccessibilityAnnouncer()
  const { announceBotWait } = controller
  // Readiness stays true on refocus so returning from Settings preserves mounted panes.
  const ready =
    controller.terminalPreferencesReady &&
    controller.accessoryPreferencesReady &&
    controller.nativeChatController.sessionViewReady
  const slow = controller.coverBot === 'slow'
  const message =
    controller.coverBot === 'failed'
      ? t('bots.items.open.failed', 'Couldn’t open this item.')
      : slow
        ? t('common.waitingForHost', 'Waiting for host…')
        : null
  useEffect(() => {
    if (message && announceBotWait) {
      void announce(message)
    }
  }, [announce, message, announceBotWait])
  return (
    <>
      {ready ? <MobileSessionSurface controller={controller} /> : null}
      {!ready || controller.coverBot ? (
        <View
          style={ready ? [styles.container, StyleSheet.absoluteFill] : styles.container}
          accessibilityLiveRegion={controller.coverBot ? 'polite' : undefined}
          aria-busy={controller.coverBot === true || (slow && !announceBotWait)}
        >
          <MobileStateView
            loading={!message}
            title={
              message ??
              (controller.itemOnly
                ? t('session.routeScreen.openingItem', 'Opening item')
                : t('session.routeScreen.openingWorkspace', 'Opening workspace'))
            }
            action={
              message
                ? { label: t('common.back', 'Back'), onPress: controller.requestLeaveSession }
                : null
            }
          />
        </View>
      ) : null}
    </>
  )
}
