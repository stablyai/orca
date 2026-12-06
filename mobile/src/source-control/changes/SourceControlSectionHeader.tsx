import type { ReactNode } from 'react'
import { cn, View } from '../../ui/primitives'
import { Text } from '../../ui/components/Text'

/**
 * A plain list's section header (Paper ListSection, plain): footnote muted, 24 above, 8 below,
 * on the 16 margin. A trailing node (text actions, a "vs main" note) sits on the same line.
 */
export function SourceControlSectionHeader({
  title,
  trailing,
  first = false,
  grouped = false
}: {
  title: string
  trailing?: ReactNode
  first?: boolean
  /** Over an inset-grouped card: lined up with the rows' text, 16 in from the card's edge. */
  grouped?: boolean
}) {
  return (
    <View
      className={cn(
        'flex-row items-center gap-3 pb-2',
        grouped ? 'px-8' : 'px-4',
        first ? 'pt-4' : 'pt-6'
      )}
    >
      <Text
        variant="footnote"
        tone="muted"
        accessibilityRole="header"
        numberOfLines={1}
        className="min-w-0 flex-1"
      >
        {title}
      </Text>
      {typeof trailing === 'string' ? (
        <Text variant="footnote" tone="muted" numberOfLines={1}>
          {trailing}
        </Text>
      ) : trailing ? (
        // A 32 sm button overhangs the 18 line instead of growing the header.
        <View className="-my-2 flex-row gap-2">{trailing}</View>
      ) : null}
    </View>
  )
}
