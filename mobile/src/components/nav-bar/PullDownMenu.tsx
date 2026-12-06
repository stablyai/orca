import { Fragment, useEffect, useRef, useState, type RefObject } from 'react'
import type { HostInstance } from 'react-native'
import { MenuLayer } from '../../ui/components/Menu'
import { duration } from '../../ui/motion'
import type { ActionSheetAction } from '../sheets/ActionSheetModal'
import { SheetActionRow, SheetGroupBand, SheetRowSeparator } from '../sheets/sheet-rows'

type PullDownMenuGroups = readonly (readonly ActionSheetAction[])[]

type PullDownMenuProps = {
  visible: boolean
  /** The button the menu drops from. */
  anchorRef: RefObject<HostInstance | null>
  /** Groups are separated by a thicker divider, like an iOS menu's sections; a builder runs only while placed. */
  groups: PullDownMenuGroups | (() => PullDownMenuGroups)
  align?: 'end' | 'center'
  onClose: () => void
}

// The iOS pull-down: a small menu dropping from the button that opened it, instead of a sheet from the bottom.
// Paper Components › Menu draws it (MenuLayer's surface, placement and motion); the rows keep this
// menu's extras: a disabled item stays, faint, and says why; a status sits before the icon.
export function PullDownMenu({ visible, anchorRef, groups, align, onClose }: PullDownMenuProps) {
  const pendingRef = useRef<(() => void) | null>(null)
  // The rows the user pressed fade out as they were, not rebuilt for what the press changed.
  const [closedOn, setClosedOn] = useState<PullDownMenuGroups | null>(null)
  if (visible && closedOn) {
    setClosedOn(null)
  }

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

  const press = (action: ActionSheetAction, shown: PullDownMenuGroups) => {
    if (action.closeBeforePress) {
      pendingRef.current = action.onPress
      onClose()
      return
    }
    action.onPress()
    if (!action.skipAutoClose) {
      setClosedOn(shown)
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
        const shown =
          closedOn ??
          (typeof groups === 'function' ? groups() : groups)
            .map((group) => group.filter(Boolean))
            .filter((group) => group.length > 0)
        return shown.map((group, groupIndex) => (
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
                  renderIcon={action.renderIcon}
                  checked={action.checked}
                  destructive={action.destructive}
                  disabled={action.disabled}
                  loading={action.loading}
                  interactive={!closing}
                  onPress={() => press(action, shown)}
                />
              </Fragment>
            ))}
          </Fragment>
        ))
      }}
    </MenuLayer>
  )
}
