import { Fragment, useEffect, useRef, useState, type ReactNode, type RefObject } from 'react'
import type { HostInstance } from 'react-native'
import { MenuLayer } from '../../ui/components/Menu'
import { Text } from '../../ui/components/Text'
import { duration } from '../../ui/motion'
import { View } from '../../ui/primitives'
import type { ActionSheetAction } from '../sheets/ActionSheetModal'
import { SheetActionRow, SheetGroupBand, SheetRowSeparator } from '../sheets/sheet-rows'

type PullDownMenuGroups = readonly (readonly ActionSheetAction[])[]

type ClosedPullDownMenuItem = Omit<ActionSheetAction, 'onPress' | 'renderIcon'> & {
  renderedIcon?: ReactNode
}

type ClosedPullDownMenuSnapshot = {
  footer: string | null
  groups: readonly (readonly ClosedPullDownMenuItem[])[]
}

function freezeMenuGroups(
  groups: PullDownMenuGroups
): readonly (readonly ClosedPullDownMenuItem[])[] {
  return groups.map((group) =>
    group.map(({ onPress: _onPress, renderIcon, ...display }) =>
      renderIcon ? { ...display, renderedIcon: renderIcon() } : display
    )
  )
}

const noop = () => {}

type PullDownMenuProps = {
  visible: boolean
  /** The button the menu drops from. */
  anchorRef: RefObject<HostInstance | null>
  /** Groups are separated by a thicker divider, like an iOS menu's sections; a builder runs only while placed. */
  groups: PullDownMenuGroups | (() => PullDownMenuGroups)
  /** Optional read-only caption below the last group; on a top-anchored menu, late updates never shift rows. */
  footer?: string | null
  align?: 'end' | 'center'
  onClose: () => void
}

// The iOS pull-down: a small menu dropping from the button that opened it, instead of a sheet from the bottom.
// Paper Components › Menu draws it (MenuLayer's surface, placement and motion); the rows keep this
// menu's extras: a disabled item stays, faint, and says why; a status sits before the icon.
export function PullDownMenu({
  visible,
  anchorRef,
  groups,
  footer,
  align,
  onClose
}: PullDownMenuProps) {
  const pendingRef = useRef<(() => void) | null>(null)
  // The rows the user pressed fade out as they were, without retaining action closures.
  const [closedOn, setClosedOn] = useState<ClosedPullDownMenuSnapshot | null>(null)
  if (visible && closedOn) {
    setClosedOn(null)
  }
  const frozen = visible ? null : closedOn

  // The snapshot goes with the menu's window once the close has played.
  useEffect(() => {
    if (visible || !closedOn) {
      return
    }
    const timer = setTimeout(() => setClosedOn(null), duration.fast)
    return () => clearTimeout(timer)
  }, [visible, closedOn])

  // An action that opens its own sheet runs once the menu's window is gone; iOS can't present over it.
  useEffect(() => {
    if (visible || !pendingRef.current) {
      return
    }
    const run = pendingRef.current
    pendingRef.current = null
    let frame = 0
    const timer = setTimeout(() => {
      frame = requestAnimationFrame(run)
    }, duration.fast)
    return () => {
      clearTimeout(timer)
      cancelAnimationFrame(frame)
    }
  }, [visible])

  const press = (
    action: ActionSheetAction,
    liveGroups: PullDownMenuGroups,
    shownFooter: string | null
  ) => {
    if (action.closeBeforePress) {
      pendingRef.current = action.onPress
      onClose()
      return
    }
    action.onPress()
    if (!action.skipAutoClose) {
      setClosedOn({ groups: freezeMenuGroups(liveGroups), footer: shownFooter })
      onClose()
    }
  }

  return (
    <MenuLayer
      visible={visible}
      anchorRef={anchorRef}
      align={align ?? 'end'}
      kind="pullDown"
      onClose={onClose}
    >
      {(closing) => {
        const shownFooter = frozen ? frozen.footer : (footer ?? null)
        const liveGroups: PullDownMenuGroups = frozen
          ? []
          : (typeof groups === 'function' ? groups() : groups)
              .map((group) => group.filter(Boolean))
              .filter((group) => group.length > 0)
        const shown: readonly (readonly (ActionSheetAction | ClosedPullDownMenuItem)[])[] =
          frozen?.groups ?? liveGroups
        return (
          <>
            {shown.map((group, groupIndex) => (
              <Fragment key={groupIndex}>
                {groupIndex > 0 ? <SheetGroupBand /> : null}
                {group.map((action, index) => (
                  <Fragment key={action.id ?? action.label}>
                    {index > 0 ? <SheetRowSeparator /> : null}
                    <SheetActionRow
                      role="menuitem"
                      label={action.label}
                      // No tooltips on a phone: a disabled item says why, a destructive one what it replaces.
                      hint={action.hint}
                      showHint={action.disabled === true || action.destructive === true}
                      status={action.status}
                      icon={action.icon}
                      renderIcon={
                        'renderedIcon' in action
                          ? () => action.renderedIcon
                          : 'renderIcon' in action
                            ? action.renderIcon
                            : undefined
                      }
                      checked={action.checked}
                      destructive={action.destructive}
                      disabled={action.disabled}
                      loading={action.loading}
                      interactive={!closing && 'onPress' in action}
                      onPress={
                        'onPress' in action ? () => press(action, liveGroups, shownFooter) : noop
                      }
                    />
                  </Fragment>
                ))}
              </Fragment>
            ))}
            {shownFooter ? (
              <>
                {shown.length > 0 ? <View className="h-[0.5px] bg-separator" /> : null}
                <View className="px-4 py-2">
                  <Text variant="footnote" tone="muted" numberOfLines={1} accessibilityRole="text">
                    {shownFooter}
                  </Text>
                </View>
              </>
            ) : null}
          </>
        )
      }}
    </MenuLayer>
  )
}
