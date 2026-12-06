import { useRef, useState } from 'react'
import type { HostInstance } from 'react-native'
import { Icon } from '../icon'
import { Pressable, View } from '../primitives'
import { PRESS_OPACITY } from '../motion'
import { useUiColors } from '../theme/use-ui-colors'
import { MenuLayer } from './Menu'
import { ChevronDownGlyph } from '../glyphs'
import { PopUpMenuRows, type MenuOption } from './menu-rows'
import { Text } from './Text'

export type PopUpButtonProps<Value extends string> = {
  options: readonly MenuOption<Value>[]
  value: Value
  onChange: (value: Value) => void
  // What the choice is, e.g. "Sort by"; the button itself reads the current value.
  accessibilityLabel?: string
  testID?: string
}

// The pop-up: a text button showing the current state, opening a single-choice menu.
export function PopUpButton<Value extends string>({
  options,
  value,
  onChange,
  accessibilityLabel,
  testID
}: PopUpButtonProps<Value>) {
  const colors = useUiColors()
  const anchorRef = useRef<HostInstance | null>(null)
  const [open, setOpen] = useState(false)
  const current = options.find((option) => option.value === value)?.label ?? ''
  return (
    <>
      <Pressable
        ref={anchorRef}
        accessibilityRole="button"
        accessibilityLabel={
          accessibilityLabel === undefined ? current : `${accessibilityLabel}, ${current}`
        }
        accessibilityState={{ expanded: open }}
        onPress={() => setOpen(true)}
        testID={testID}
        className="self-start"
      >
        {({ pressed }) => (
          <View
            className="h-11 flex-row items-center gap-1"
            style={{ opacity: pressed ? PRESS_OPACITY : 1 }}
          >
            <Text tone="brand" numberOfLines={1}>
              {current}
            </Text>
            <Icon icon={ChevronDownGlyph} size={16} color={colors.brandText} />
          </View>
        )}
      </Pressable>
      <MenuLayer
        visible={open}
        anchorRef={anchorRef}
        align="start"
        kind="popUp"
        onClose={() => setOpen(false)}
      >
        {(closing) => (
          <PopUpMenuRows
            options={options}
            value={value}
            interactive={!closing}
            onSelect={(next) => {
              setOpen(false)
              if (next !== value) {
                onChange(next)
              }
            }}
          />
        )}
      </MenuLayer>
    </>
  )
}
