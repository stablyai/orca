import type { Ref } from 'react'
import { ActivityIndicator, type HostInstance } from 'react-native'
import type { LucideIcon } from 'lucide-react-native'
import { NavRailSlot } from '../../layout/nav-rail'
import { triggerMediumImpact } from '../../platform/haptics/haptics'
import { useStartTick } from '../../platform/haptics/start-tick'
import { useReadBeforePress } from '../bottom-drawer/second-tap-guard'
import { NavBarButton, NavBarButtonGroup } from './NavBarButton'

type RailMainActionProps = {
  ref?: Ref<HostInstance>
  label: string
  icon: LucideIcon
  onPress: () => void
  busy?: boolean
  disabled?: boolean
  accessibilityHint?: string
  /** Opens the menu that is attached to the page's own button. */
  onLongPress?: () => void
}

/** The page's main action, last in the side strip in blue: what its own `SheetPrimaryButton` takes elsewhere. */
export function RailMainAction(props: RailMainActionProps) {
  return (
    <NavRailSlot slot="main">
      <NavBarButtonGroup rail main>
        <MainButton {...props} />
      </NavBarButtonGroup>
    </NavRailSlot>
  )
}

function MainButton({
  ref,
  label,
  icon,
  onPress,
  busy = false,
  disabled = false,
  accessibilityHint,
  onLongPress
}: RailMainActionProps) {
  const notePress = useStartTick(busy)
  // Every page's comes up in the same place: a double tap on one must not press the next one's.
  const wasUp = useReadBeforePress()
  return (
    <NavBarButton
      ref={ref}
      icon={busy ? BusyIcon : icon}
      accessibilityLabel={label}
      accessibilityHint={accessibilityHint}
      onPress={() => {
        if (wasUp()) {
          notePress()
          onPress()
        }
      }}
      onLongPress={
        onLongPress &&
        (() => {
          triggerMediumImpact()
          onLongPress()
        })
      }
      busy={busy}
      disabled={disabled || busy}
    />
  )
}

function BusyIcon({ color }: { color?: string }) {
  return <ActivityIndicator size="small" color={color} />
}
