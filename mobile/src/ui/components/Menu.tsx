import type { IconSvgObject } from '@hugeicons/core-free-icons/types'
import { Fragment, useRef, type ReactNode } from 'react'
import { Platform, Pressable, StyleSheet, View, type HostInstance } from 'react-native'
import { MotionView } from '../../components/motion/css-transition'
import { useReduceMotion } from '../../platform/accessibility/use-reduced-motion'
import { Icon } from '../icons/Icon'
import { ArrowDown01Icon, MoreHorizontalIcon, Tick02Icon } from '../icons/icon-set'
import { pressScaleDimStyle, rowHighlightStyle } from '../motion/press-motion'
import { hitTarget, space } from '../theme/tokens'
import { uiStyleSheet, useUiColors, useUiStyles } from '../theme/ui-theme'
import { IconButton } from './IconButton'
import { MenuPopover, useMenuState } from './MenuPopover'
import { Text } from './Text'

// Paper's Menu board. Pop-up width 280 is M3's menu max, as Paper notes.
const POP_UP_WIDTH = 280
const ICON_SIZE = 20
// Raw in Paper: 11 above and below body's 22 pt line makes the 44 pt row.
const ITEM_PADDING_Y = 11
// The pop-up's hairlines start under the label, past the check column.
const POP_UP_SEPARATOR_INSET = space[4] + ICON_SIZE + space[3]

export type MenuAction = {
  label: string
  // Icons on all items or none.
  icon?: IconSvgObject
  // Last and red; the caller opens a confirm.
  destructive?: boolean
  onPress: () => void
}

export type PullDownMenuProps = {
  // Read by screen readers for the ⋯ button.
  label: string
  // At most three groups, split by an 8 pt band. Hide unavailable items rather than dimming them.
  groups: readonly (readonly MenuAction[])[]
}

/** Secondary actions from a ⋯ More button. An action runs once the menu has closed. */
export function PullDownMenu({ label, groups }: PullDownMenuProps): React.JSX.Element {
  const styles = useUiStyles(sheet)
  const anchorRef = useRef<HostInstance>(null)
  const menu = useMenuState()
  return (
    <>
      <View ref={anchorRef} collapsable={false} style={styles.moreAnchor}>
        <IconButton icon={MoreHorizontalIcon} label={label} onPress={menu.show} />
      </View>
      <MenuPopover anchorRef={anchorRef} menu={menu}>
        {groups.map((group, groupIndex) => (
          <Fragment key={groupIndex}>
            {groupIndex > 0 ? <View style={styles.groupGap} /> : null}
            {group.map((action, index) => (
              <Fragment key={action.label}>
                {index > 0 ? <View style={styles.separator} /> : null}
                <MenuItem
                  enabled={menu.open}
                  onPress={() => menu.pick(action.onPress)}
                  style={styles.pullDownItem}
                >
                  <Text
                    tone={action.destructive ? 'dangerText' : 'foreground'}
                    numberOfLines={1}
                    style={styles.label}
                  >
                    {action.label}
                  </Text>
                  {action.icon ? (
                    <View>
                      <Icon
                        icon={action.icon}
                        size={ICON_SIZE}
                        tone={action.destructive ? 'destructive' : 'default'}
                      />
                    </View>
                  ) : null}
                </MenuItem>
              </Fragment>
            ))}
          </Fragment>
        ))}
      </MenuPopover>
    </>
  )
}

export type PopUpOption<T extends string> = {
  value: T
  label: string
}

export type PopUpMenuProps<T extends string> = {
  // Read by screen readers ("Sort by"); the button shows the current option.
  label: string
  // At least three; long labels truncate.
  options: readonly PopUpOption<T>[]
  selected: T
  onSelect: (value: T) => void
}

/** Picks one of several states; the check leads the current one. */
export function PopUpMenu<T extends string>({
  label,
  options,
  selected,
  onSelect
}: PopUpMenuProps<T>): React.JSX.Element {
  const styles = useUiStyles(sheet)
  const reduceMotion = useReduceMotion()
  const anchorRef = useRef<HostInstance>(null)
  const menu = useMenuState()
  const current = options.find((option) => option.value === selected)
  return (
    <>
      <Pressable
        onPress={menu.show}
        role="button"
        // Browsers ignore aria-valuetext on a button, so the page names the current option in the label.
        aria-label={Platform.OS === 'web' && current ? `${label}, ${current.label}` : label}
        aria-valuetext={current?.label}
        aria-expanded={menu.open}
        style={styles.popUpTarget}
      >
        {({ pressed }) => (
          // The menu hangs from the drawn label, not the row a stretching parent gives the target.
          <View ref={anchorRef} collapsable={false} style={styles.popUpAnchor}>
            <MotionView style={[styles.popUpButton, pressScaleDimStyle(pressed, reduceMotion)]}>
              <Text tone="brandText" numberOfLines={1} style={styles.popUpLabel}>
                {current?.label}
              </Text>
              <Icon icon={ArrowDown01Icon} size={16} tone="brandText" />
            </MotionView>
          </View>
        )}
      </Pressable>
      <MenuPopover anchorRef={anchorRef} menu={menu} width={POP_UP_WIDTH}>
        {options.map((option, index) => {
          const checked = option.value === selected
          return (
            <Fragment key={option.value}>
              {index > 0 ? <View style={[styles.separator, styles.popUpSeparator]} /> : null}
              <MenuItem
                enabled={menu.open}
                checked={checked}
                onPress={() => menu.pick(checked ? null : () => onSelect(option.value))}
                style={styles.popUpItem}
              >
                <View style={styles.check}>
                  {checked ? <Icon icon={Tick02Icon} size={ICON_SIZE} /> : null}
                </View>
                <Text numberOfLines={1} style={styles.label}>
                  {option.label}
                </Text>
              </MenuItem>
            </Fragment>
          )
        })}
      </MenuPopover>
    </>
  )
}

function MenuItem({
  enabled,
  checked,
  onPress,
  style,
  children
}: {
  enabled: boolean
  checked?: boolean
  onPress: () => void
  style: React.ComponentProps<typeof View>['style']
  children: ReactNode
}): React.JSX.Element {
  const colors = useUiColors()
  return (
    <Pressable
      onPress={onPress}
      disabled={!enabled}
      role="menuitem"
      aria-checked={checked}
      style={style}
    >
      {({ pressed }) => (
        <>
          <MotionView style={rowHighlightStyle(pressed, colors)} />
          {children}
        </>
      )}
    </Pressable>
  )
}

const sheet = uiStyleSheet(({ colors }) => ({
  moreAnchor: { width: hitTarget, height: hitTarget },
  popUpTarget: { maxWidth: '100%' },
  popUpAnchor: { alignSelf: 'flex-start', maxWidth: '100%' },
  popUpButton: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: space[1],
    height: hitTarget
  },
  popUpLabel: { flexShrink: 1 },
  pullDownItem: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: space[8],
    paddingVertical: ITEM_PADDING_Y,
    paddingHorizontal: space[4]
  },
  popUpItem: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: space[3],
    paddingVertical: ITEM_PADDING_Y,
    paddingHorizontal: space[4]
  },
  label: { flexGrow: 1, flexShrink: 1, minWidth: 0 },
  check: { width: ICON_SIZE, height: ICON_SIZE },
  separator: {
    height: StyleSheet.hairlineWidth,
    marginLeft: space[4],
    backgroundColor: colors.separator
  },
  popUpSeparator: { marginLeft: POP_UP_SEPARATOR_INSET },
  groupGap: { height: space[2], backgroundColor: colors.fill }
}))
