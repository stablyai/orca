import { Fragment, type ReactNode } from 'react'
import { CheckGlyph } from '../glyphs'
import { ScrollView } from 'react-native'
import type { ActionSheetAction } from '../../components/sheets/ActionSheetModal'
import { Icon } from '../icon'
import { cn, MotionSurface, Pressable, View } from '../primitives'
import { pressFillStyle } from '../press'
import { useUiColors } from '../theme/use-ui-colors'
import { Text } from './Text'

// Paper Components › Menu: the drawn surface and its rows. Pull-down: actions, icons trailing,
// groups split by an 8 pt fill band, destructive last. Pop-up: one state, check leading.

export type MenuGroups = readonly (readonly ActionSheetAction[])[]

export type MenuOption<Value extends string> = { value: Value; label: string }

// Hidden, not dimmed: unavailable items leave the menu, and empty groups with them.
function visibleGroups(groups: MenuGroups): ActionSheetAction[][] {
  return groups
    .map((group) => group.filter((action) => Boolean(action) && !action.disabled))
    .filter((group) => group.length > 0)
}

function Separator({ inset }: { inset: 'pullDown' | 'popUp' }) {
  return (
    <View className={inset === 'pullDown' ? 'pl-4' : 'pl-12'}>
      <View className="h-[0.5px] bg-separator" />
    </View>
  )
}

export function PullDownMenuRows({
  groups,
  onPress,
  interactive = true
}: {
  groups: MenuGroups
  onPress: (action: ActionSheetAction) => void
  interactive?: boolean
}) {
  const colors = useUiColors()
  return visibleGroups(groups).map((group, groupIndex) => (
    <Fragment key={groupIndex}>
      {groupIndex > 0 ? <View className="h-2 bg-fill" /> : null}
      {group.map((action, index) => {
        const color = action.destructive ? colors.dangerText : colors.foreground
        const ActionIcon = action.checked ? CheckGlyph : action.icon
        return (
          <Fragment key={action.id ?? action.label}>
            {index > 0 ? <Separator inset="pullDown" /> : null}
            <Pressable
              accessibilityRole="menuitem"
              accessibilityLabel={action.label}
              accessibilityHint={action.hint}
              accessibilityState={
                action.checked === undefined ? undefined : { checked: action.checked }
              }
              disabled={!interactive || action.loading}
              onPress={() => onPress(action)}
            >
              {({ pressed }) => (
                <MotionSurface
                  className="flex-row items-center gap-8 px-4 py-[11px]"
                  style={pressFillStyle(pressed, colors.fillPressed)}
                >
                  <Text
                    tone={action.destructive ? 'danger' : 'foreground'}
                    numberOfLines={1}
                    className="shrink grow"
                  >
                    {action.label}
                  </Text>
                  {ActionIcon ? (
                    <Icon icon={ActionIcon} size={20} color={color} />
                  ) : action.renderIcon ? (
                    action.renderIcon()
                  ) : null}
                </MotionSurface>
              )}
            </Pressable>
          </Fragment>
        )
      })}
    </Fragment>
  ))
}

export function PopUpMenuRows<Value extends string>({
  options,
  value,
  onSelect,
  interactive = true
}: {
  options: readonly MenuOption<Value>[]
  value: Value
  onSelect: (value: Value) => void
  interactive?: boolean
}) {
  const colors = useUiColors()
  return options.map((option, index) => {
    const selected = option.value === value
    return (
      <Fragment key={option.value}>
        {index > 0 ? <Separator inset="popUp" /> : null}
        <Pressable
          accessibilityRole="menuitem"
          accessibilityLabel={option.label}
          accessibilityState={{ checked: selected }}
          disabled={!interactive}
          onPress={() => onSelect(option.value)}
        >
          {({ pressed }) => (
            <MotionSurface
              className="flex-row items-center gap-3 px-4 py-[11px]"
              style={pressFillStyle(pressed, colors.fillPressed)}
            >
              {selected ? (
                <Icon icon={CheckGlyph} size={20} color={colors.foreground} />
              ) : (
                <View className="w-5" />
              )}
              <Text numberOfLines={1} className="min-w-0 flex-1">
                {option.label}
              </Text>
            </MotionSurface>
          )}
        </Pressable>
      </Fragment>
    )
  })
}

// The drawn menu: popover, radius 16, elevation 1 with its ring. Pull-down hugs its rows; pop-up is 280.
export function MenuSurface({
  kind,
  maxHeight,
  children
}: {
  kind: 'pullDown' | 'popUp'
  maxHeight?: number
  children: ReactNode
}) {
  return (
    // The shadow sits outside the clip so overflow can't cut it.
    <View
      accessibilityRole="menu"
      className={cn('rounded-lg shadow-menu', kind === 'popUp' && 'w-70')}
    >
      <View className="overflow-hidden rounded-lg bg-popover">
        <ScrollView
          bounces={false}
          showsVerticalScrollIndicator={false}
          style={maxHeight === undefined ? undefined : { maxHeight }}
        >
          {children}
        </ScrollView>
      </View>
    </View>
  )
}
