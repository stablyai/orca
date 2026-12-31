import { useEffect, useState, type ComponentType } from 'react'
import { Search } from 'lucide-react-native'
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
  const shown = opened || searching
  useEffect(() => {
    if (!shown) {
      onCoveredHeightChange?.(bottomInset)
    }
  }, [shown, bottomInset, onCoveredHeightChange])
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
          autoFocus={opened}
          onClosed={() => setOpened(false)}
          onBlur={() => {
            props.onBlur?.()
            if (!searching) {
              setOpened(false)
            }
          }}
        />
      ) : null}
    </>
  )
}
