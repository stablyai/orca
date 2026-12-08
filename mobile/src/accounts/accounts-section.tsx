import { Children, isValidElement, type ReactNode } from 'react'
import { ListRowSeparatorContext } from '../ui/components/ListRow'
import { Text } from '../ui/components/Text'
import { cn, View } from '../ui/primitives'

// Paper's grouped ListSection with the provider's 16 logo before the header, which ListSection's
// string header can't carry.
export function AccountsSection({
  header,
  logo,
  footer,
  first = false,
  children
}: {
  header: string
  logo: ReactNode
  footer?: string
  first?: boolean
  children: ReactNode
}) {
  const rows = Children.toArray(children).filter(isValidElement)
  return (
    <View className={cn('px-4', first ? 'pt-4' : 'pt-6')}>
      <View className="flex-row items-center gap-1 px-4 pb-2">
        {logo}
        <Text
          variant="footnote"
          tone="muted"
          accessibilityRole="header"
          numberOfLines={1}
          className="shrink"
        >
          {header}
        </Text>
      </View>
      <View className="overflow-hidden rounded-lg bg-card">
        {rows.map((row, index) => (
          <ListRowSeparatorContext value={index < rows.length - 1} key={String(row.key)}>
            {row}
          </ListRowSeparatorContext>
        ))}
      </View>
      {footer ? (
        <View className="px-4 pt-2">
          <Text variant="footnote" tone="muted">
            {footer}
          </Text>
        </View>
      ) : null}
    </View>
  )
}
