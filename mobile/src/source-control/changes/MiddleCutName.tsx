import { sliceAtCodeUnitLimit } from '../../../../src/shared/text/surrogate-safe-text-slice'
import { cn, View } from '../../ui/primitives'
import { Text, type TextTone, type TextVariant, type TextWeight } from '../../ui/components/Text'

// Room kept for the end of a long name: its extension and a few letters before it.
const NAME_END = 6

/** MiddleCutFileName in a Paper text style: one line that cuts a long name in the middle. */
export function MiddleCutName({
  name,
  variant = 'body',
  tone = 'foreground',
  weight,
  className
}: {
  name: string
  variant?: TextVariant
  tone?: TextTone
  weight?: TextWeight
  className?: string
}) {
  const dot = name.lastIndexOf('.')
  const keep = dot > 0 ? name.length - dot + NAME_END : NAME_END * 2
  if (name.length <= keep * 2) {
    return (
      <Text variant={variant} tone={tone} weight={weight} className={className} numberOfLines={1}>
        {name}
      </Text>
    )
  }
  const split = sliceAtCodeUnitLimit(name, name.length - keep).length
  return (
    <View className="min-w-0 flex-row">
      <Text
        variant={variant}
        tone={tone}
        weight={weight}
        className={cn('shrink', className)}
        numberOfLines={1}
      >
        {name.slice(0, split)}
      </Text>
      <Text
        variant={variant}
        tone={tone}
        weight={weight}
        className={cn('shrink-0', className)}
        numberOfLines={1}
      >
        {name.slice(split)}
      </Text>
    </View>
  )
}
