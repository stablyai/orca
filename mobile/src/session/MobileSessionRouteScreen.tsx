import { MobileSessionSurface } from './MobileSessionSurface'
import { useMobileSessionController } from './use-mobile-session-controller'
import { useMobileTranslation } from '../i18n/use-mobile-translation'
import { Spinner } from '../ui/components/Progress'
import { View } from '../ui/primitives'

// Keep the screen importable by the page; native route modules mount the shell.
export function MobileSessionRouteScreen() {
  const t = useMobileTranslation()
  const controller = useMobileSessionController()
  // Readiness stays true on refocus so returning from Settings preserves mounted panes.
  if (
    !controller.terminalPreferencesReady ||
    !controller.accessoryPreferencesReady ||
    !controller.nativeChatController.sessionViewReady
  ) {
    return (
      <View className="flex-1 items-center justify-center bg-background">
        <Spinner label={t('session.routeScreen.openingWorkspace', 'Opening workspace')} />
      </View>
    )
  }
  return <MobileSessionSurface controller={controller} />
}
