import { use, type ReactNode } from 'react'
import { StyleSheet } from 'react-native'
import { MiddleEllipsisText } from '../components/text/MiddleEllipsisText'
import { triggerSelection } from '../platform/haptics/haptics'
import { ListRowSeparatorContext, listRowTextInset } from '../ui/components/ListRow'
import { Text } from '../ui/components/Text'
import { CheckGlyph } from '../ui/glyphs'
import { Icon } from '../ui/icon'
import { MotionSurface, Pressable, styled, View } from '../ui/primitives'
import { pressFillStyle } from '../ui/press'
import { useUiColors } from '../ui/theme/use-ui-colors'

// Keeps an email's name whole on the page, where text only ellipsizes at the end.
const EmailTitle = styled(MiddleEllipsisText, { className: 'style' })

const VALUE_TONE = { muted: 'muted', brand: 'brand' } as const

export type AccountRowProps = {
  title: string
  titleEllipsis?: 'email'
  subtitle?: string
  // A status to act on, e.g. "Signed out".
  subtitleTone?: 'muted' | 'danger'
  // Usage bars and status notes under the text; Paper's ListRow has no slot for them.
  detail?: ReactNode
  // A 24 mark before the text, e.g. the agent's logo.
  leading?: ReactNode
  value?: string
  valueTone?: keyof typeof VALUE_TONE
  // A spinner while the row's switch runs.
  accessory?: ReactNode
  // Defined on a pickable row: a brand check marks the picked one.
  selected?: boolean
  onPress?: () => void
  accessibilityLabel?: string
  accessibilityRole?: 'button' | 'link'
}

// Paper's ListRow anatomy (px 16, py 12, gap 12, two-line title semibold, subtitle subhead muted,
// brand-text check), with the account's usage under its text.
export function AccountRow({
  title,
  titleEllipsis,
  subtitle,
  subtitleTone = 'muted',
  detail,
  leading,
  value,
  valueTone = 'muted',
  accessory,
  selected,
  onPress,
  accessibilityLabel,
  accessibilityRole
}: AccountRowProps) {
  const colors = useUiColors()
  const separator = use(ListRowSeparatorContext)
  const twoLine = subtitle !== undefined
  const inset = listRowTextInset(
    leading === undefined ? undefined : { kind: 'custom', node: leading, width: 24 }
  )
  const content = (pressed: boolean) => (
    <MotionSurface
      className="min-h-11 flex-row items-center gap-3 px-4 py-3"
      style={pressFillStyle(pressed, colors.fillPressed)}
    >
      {leading !== undefined ? <View className="w-6 items-center">{leading}</View> : null}
      <View className="min-w-0 flex-1">
        {titleEllipsis ? (
          <EmailTitle
            text={title}
            email
            className={
              twoLine
                ? 'text-body font-semibold text-foreground'
                : 'text-body font-regular text-foreground'
            }
          />
        ) : (
          <Text variant={twoLine ? 'headline' : 'body'} numberOfLines={1}>
            {title}
          </Text>
        )}
        {twoLine ? (
          <Text variant="subhead" tone={subtitleTone} numberOfLines={2}>
            {subtitle}
          </Text>
        ) : null}
        {detail}
      </View>
      {value !== undefined ? (
        <Text
          variant="body"
          tone={VALUE_TONE[valueTone]}
          numberOfLines={1}
          className="max-w-[60%] shrink"
        >
          {value}
        </Text>
      ) : null}
      {accessory}
      {selected ? <Icon icon={CheckGlyph} size={20} color={colors.brandText} /> : null}
      {separator ? (
        <View
          pointerEvents="none"
          className="absolute right-0 bottom-0 bg-separator"
          style={{ left: inset, height: StyleSheet.hairlineWidth }}
        />
      ) : null}
    </MotionSurface>
  )
  if (onPress === undefined) {
    return <View>{content(false)}</View>
  }
  return (
    <Pressable
      onPress={() => {
        // Picking a new option ticks; re-tapping the picked one doesn't.
        if (selected === false) {
          triggerSelection()
        }
        onPress()
      }}
      accessibilityRole={accessibilityRole ?? (selected === undefined ? 'button' : 'radio')}
      accessibilityLabel={accessibilityLabel ?? (value ? `${title}, ${value}` : title)}
      accessibilityState={selected === undefined ? {} : { checked: selected, selected }}
    >
      {({ pressed }) => content(pressed)}
    </Pressable>
  )
}
