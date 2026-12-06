import { Children, isValidElement, type ReactNode } from 'react'
import { cn, View } from '../primitives'
import { ListRowSeparatorContext } from './ListRow'
import { Text } from './Text'

// Paper Components › ListSection (SwiftUI List .insetGrouped / plain, HIG lists and tables).
// Plain: full-bleed rows under a 13/18 muted header, 24 above a later group, 8 below.
// Grouped: a radius-lg card inside the 16 margin on the grouped background, 24 between sections,
// footers explain a group, the destructive section comes last.
export type ListSectionVariant = 'plain' | 'grouped'

export type ListSectionProps = {
  variant?: ListSectionVariant
  header?: string
  footer?: string
  // Hairlines between rows, inset to where each row's text starts.
  separators?: boolean
  // The first section on the page: plain headers sit 16 below the top instead of 24.
  first?: boolean
  children: ReactNode
  className?: string
}

export function ListSection({
  variant = 'grouped',
  header,
  footer,
  separators = true,
  first = false,
  children,
  className
}: ListSectionProps) {
  const rows = Children.toArray(children).filter(isValidElement)
  const body = rows.map((row, index) => (
    <ListRowSeparatorContext value={separators && index < rows.length - 1} key={row.key ?? index}>
      {row}
    </ListRowSeparatorContext>
  ))

  if (variant === 'plain') {
    return (
      <View className={className}>
        {header ? (
          <View className={cn('px-4 pb-2', first ? 'pt-4' : 'pt-6')}>
            <SectionHeaderText>{header}</SectionHeaderText>
          </View>
        ) : null}
        {body}
        {footer ? <SectionFooter text={footer} /> : null}
      </View>
    )
  }

  return (
    <View className={cn('px-4', first ? 'pt-4' : 'pt-6', className)}>
      {header ? (
        <View className="px-4 pb-2">
          <SectionHeaderText>{header}</SectionHeaderText>
        </View>
      ) : null}
      <View className="overflow-hidden rounded-lg bg-card curve-continuous">{body}</View>
      {footer ? <SectionFooter text={footer} /> : null}
    </View>
  )
}

function SectionHeaderText({ children }: { children: string }) {
  return (
    <Text variant="footnote" tone="muted" accessibilityRole="header" numberOfLines={1}>
      {children}
    </Text>
  )
}

function SectionFooter({ text }: { text: string }) {
  return (
    <View className="px-4 pt-2">
      <Text variant="footnote" tone="muted">
        {text}
      </Text>
    </View>
  )
}
