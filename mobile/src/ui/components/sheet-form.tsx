import type { ReactNode } from 'react'
import { Icon } from '../icon'
import { MotionSurface, Pressable, View } from '../primitives'
import { pressFillStyle } from '../press'
import { useUiColors } from '../theme/use-ui-colors'
import { CheckGlyph } from '../glyphs'
import { Text } from './Text'

// Paper Components › Sheet: the form body's field spacing and the picker sheet's option list.

// Form body: 16 in from the edges and the header, 24 between fields.
export function SheetForm({ children }: { children: ReactNode }) {
  return <View className="gap-6 px-4 pt-4">{children}</View>
}

// One field: a footnote label 8 above its control.
export function SheetField({ label, children }: { label: string; children: ReactNode }) {
  return (
    <View className="gap-2">
      <Text variant="footnote" tone="muted">
        {label}
      </Text>
      {children}
    </View>
  )
}

export type SheetOption<Value extends string> = { value: Value; label: string }

// A picker sheet's single-choice list: tap picks (the caller closes); the current one has a brand check.
export function SheetOptions<Value extends string>({
  options,
  value,
  onSelect
}: {
  options: readonly SheetOption<Value>[]
  value: Value | null
  onSelect: (value: Value) => void
}) {
  const colors = useUiColors()
  return (
    <View className="pt-2">
      {options.map((option, index) => {
        const selected = option.value === value
        return (
          <View key={option.value}>
            {index > 0 ? (
              <View className="pl-4">
                <View className="h-[0.5px] bg-separator" />
              </View>
            ) : null}
            <Pressable
              accessibilityRole="radio"
              accessibilityLabel={option.label}
              accessibilityState={{ checked: selected }}
              onPress={() => onSelect(option.value)}
            >
              {({ pressed }) => (
                <MotionSurface
                  className="min-h-11 flex-row items-center gap-3 px-4 py-[11px]"
                  style={pressFillStyle(pressed, colors.fillPressed)}
                >
                  <Text numberOfLines={1} className="min-w-0 flex-1">
                    {option.label}
                  </Text>
                  {selected ? (
                    <Icon icon={CheckGlyph} size={20} color={colors.brandText} />
                  ) : (
                    <View className="w-5" />
                  )}
                </MotionSurface>
              )}
            </Pressable>
          </View>
        )
      })}
    </View>
  )
}
