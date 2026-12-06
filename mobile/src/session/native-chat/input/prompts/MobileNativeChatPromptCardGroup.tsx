import { Children, Fragment, isValidElement, type ReactNode } from 'react'
import { Text } from '../../../../ui/components/Text'
import { ActivityIndicator, cn, MotionSurface, Pressable, View } from '../../../../ui/primitives'
import { pressFillStyle } from '../../../../ui/press'
import { useUiColors } from '../../../../ui/theme/use-ui-colors'
import { ASK_CLASS } from './MobileNativeChatAsk.styles'

/** The card's inset group: its rows with hairlines between them, inset to where the text starts. */
export function MobileNativeChatPromptCardGroup({
  inset = 'text',
  className,
  children
}: {
  /** `text` lines up with the row text after the 20 mark; `edge` with the row's 16 inset. */
  inset?: 'text' | 'edge'
  className?: string
  children: ReactNode
}): React.JSX.Element {
  const rows = Children.toArray(children).filter(isValidElement)
  return (
    <View className={cn(ASK_CLASS.group, className)}>
      {rows.map((row, index) => (
        <Fragment key={String(row.key)}>
          {index > 0 ? (
            <View className={inset === 'text' ? 'pl-12' : 'pl-4'}>
              <View className="h-[0.5px] bg-separator" />
            </View>
          ) : null}
          {row}
        </Fragment>
      ))}
    </View>
  )
}

/** One answer in the group: the row's label, and a spinner after it while its send is out. */
export function MobileNativeChatPromptChoiceRow({
  label,
  destructive = false,
  pending = false,
  disabled = false,
  onPress
}: {
  label: string
  destructive?: boolean
  pending?: boolean
  disabled?: boolean
  onPress: () => void
}): React.JSX.Element {
  const colors = useUiColors()
  const off = disabled || pending
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={{ disabled: off, busy: pending }}
      aria-busy={pending}
      disabled={off}
      onPress={onPress}
    >
      {({ pressed }) => (
        <MotionSurface
          className={ASK_CLASS.row}
          style={pressFillStyle(pressed, colors.fillPressed)}
        >
          <View className={ASK_CLASS.rowBody}>
            <Text
              weight="medium"
              tone={disabled && !pending ? 'faint' : destructive ? 'danger' : 'foreground'}
            >
              {label}
            </Text>
          </View>
          {pending ? <ActivityIndicator size="small" color={colors.foreground} /> : null}
        </MotionSurface>
      )}
    </Pressable>
  )
}
