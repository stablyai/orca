import { useEffect, useState, type ComponentType } from 'react'
import { useSafeAreaInsets } from 'react-native-safe-area-context'
import { Search } from 'lucide-react-native'
import { spacing } from '../../theme/mobile-theme'
import { NavRailSlot } from '../../layout/nav-rail'
import { CountBadge } from '../feedback/CountBadge'
import type { BottomSearchBarProps, SearchBarProps } from './BottomSearchBar'
import { NavBarButton, NavBarButtonGroup } from './NavBarButton'

/** The search bar beside a side strip: its buttons stand there, and the field rises only to search. */
export function RailSearchBar({
  Bar,
  ...props
}: BottomSearchBarProps & { Bar: ComponentType<SearchBarProps> }) {
  const { leading, primary, bottomInset, onCoveredHeightChange, hidden = false } = props
  const [opened, setOpened] = useState(false)
  const searching = props.hasSearch ?? props.value.trim() !== ''
  const focusRequested = opened || props.autoFocus === true
  const shown = focusRequested || searching
  // Home's lists count on the bar for the room over the home indicator.
  const room = Math.max(bottomInset, useSafeAreaInsets().bottom, spacing.lg)
  useEffect(() => {
    if (!shown) {
      onCoveredHeightChange?.(room)
    }
  }, [shown, room, onCoveredHeightChange])
  return (
    <>
      {hidden ? null : (
        <NavRailSlot slot="tools">
          {leading ? (
            <NavBarButton
              {...leading}
              badge={leading.badge ? <CountBadge count={leading.badge} /> : undefined}
            />
          ) : null}
          <NavBarButton
            icon={Search}
            accessibilityLabel={props.accessibilityLabel ?? props.placeholder}
            disabled={props.editable === false}
            active={shown}
            onPress={() => setOpened(true)}
          />
        </NavRailSlot>
      )}
      {primary && !hidden ? (
        <NavRailSlot slot="main">
          <NavBarButtonGroup rail main>
            <NavBarButton {...primary} badge={undefined} />
          </NavBarButtonGroup>
        </NavRailSlot>
      ) : null}
      {shown ? (
        <Bar
          {...props}
          leading={undefined}
          primary={undefined}
          // A search already under way when the phone folds is not asked for again.
          autoFocus={focusRequested}
          onClosed={() => setOpened(false)}
          // Open while it has the focus, so emptying it keeps it, and Search can call it back.
          onFocus={() => {
            props.onFocus?.()
            setOpened(true)
          }}
          onBlur={() => {
            props.onBlur?.()
            setOpened(false)
          }}
        />
      ) : null}
    </>
  )
}
