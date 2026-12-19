import { ChevronLeft } from 'lucide-react-native'
import { useWindowDimensions } from 'react-native'
import { NavBarButton } from '../components/nav-bar/NavBarButton'
import { useMobileTranslation } from '../i18n/use-mobile-translation'
import { duoRailBackFrame } from '../layout/duo-status-row'
import { useReservedRegions } from '../layout/reserved-regions'
import { getSideRailStrip } from '../layout/side-rail-strip'
import { useWindowSafeAreaInsets } from '../layout/side-safe-area'
import { DuoRailBackQuickSwitcher } from './back-switcher/DuoRailBackQuickSwitcher'
import { duoRailBackVisible } from './duo-rail-back'
import { useDuoChatExpanded } from './duo-chat-width'
import { useDuoRailBackShown } from './use-duo-rail-back-shown'

/** Back sits below the status occlusion, on the cluster's midX, and hides while the keyboard is up. */

export function DuoRailBackButton({
  chatVisible,
  keyboardInset,
  onBack
}: {
  chatVisible: boolean
  keyboardInset: number
  onBack: () => void
}) {
  const t = useMobileTranslation()
  const expanded = useDuoChatExpanded()
  const { width, height } = useWindowDimensions()
  const insets = useWindowSafeAreaInsets()
  const { occlusions } = useReservedRegions()
  const shown = useDuoRailBackShown()
  const strip = getSideRailStrip({
    windowWidth: width,
    windowHeight: height,
    insets,
    occlusions
  })
  if (
    !shown ||
    !duoRailBackVisible({ chatVisible, expanded, strip, keyboardInset }) ||
    strip === null
  ) {
    return null
  }
  const frame = duoRailBackFrame({
    windowWidth: width,
    windowHeight: height,
    strip,
    occlusions
  })
  return (
    <DuoRailBackQuickSwitcher
      frame={frame}
      strip={strip}
      windowWidth={width}
      windowHeight={height}
      insets={insets}
      onBack={onBack}
    >
      {({ onPress, onLongPress }) => (
        <NavBarButton
          accessibilityLabel={t('session.header.backToWorktrees', 'Back to worktrees')}
          icon={ChevronLeft}
          onPress={onPress}
          {...({ onLongPress } as Record<string, unknown>)}
          size={frame.size}
        />
      )}
    </DuoRailBackQuickSwitcher>
  )
}
