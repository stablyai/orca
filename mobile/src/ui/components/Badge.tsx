import { cn, View } from '../primitives'
import { Text } from './Text'

// Paper Components › Badge. Count and dot are for critical attention only (danger); status labels
// are the soft Radix form and never wrap, so keep them to one or two words.

// "99+" past 99, so a count never runs past four characters.
export function formatBadgeCount(count: number): string {
  return count > 99 ? '99+' : String(count)
}

// Solid step 9 (Paper Color board): danger for critical counts, warning (amber, dark text) for "needs you".
export type CountBadgeTone = 'danger' | 'warning'

export function CountBadge({
  count,
  tone = 'danger',
  ringClassName,
  className
}: {
  count: number
  tone?: CountBadgeTone
  // Over an icon: the surface colour behind it, cut out as a 2 pt ring.
  ringClassName?: string
  className?: string
}) {
  return (
    <View
      className={cn(
        'flex-row items-center justify-center rounded-full',
        tone === 'warning' ? 'bg-warning' : 'bg-danger',
        // The ring sits outside the 20 badge, so a ringed badge grows by 2 each side.
        ringClassName ? cn('h-6 min-w-6 border-2 px-2', ringClassName) : 'h-5 min-w-5 px-1.5',
        className
      )}
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
    >
      <Text
        variant="caption"
        weight="medium"
        tone="inherit"
        className={tone === 'warning' ? 'text-warning-foreground' : 'text-brand-foreground'}
        numberOfLines={1}
      >
        {formatBadgeCount(count)}
      </Text>
    </View>
  )
}

export function BadgeDot({ className }: { className?: string }) {
  return <View className={cn('size-1.5 rounded-full bg-danger', className)} />
}

export type StatusTone = 'neutral' | 'brand' | 'success' | 'warning' | 'danger' | 'info'

const STATUS_FILL: Record<StatusTone, string> = {
  neutral: 'bg-fill',
  brand: 'bg-brand-subtle',
  success: 'bg-success-subtle',
  warning: 'bg-warning-subtle',
  danger: 'bg-danger-subtle',
  info: 'bg-info-subtle'
}

const STATUS_TEXT: Record<StatusTone, string> = {
  neutral: 'text-muted-foreground',
  brand: 'text-brand-text',
  success: 'text-success-text',
  warning: 'text-warning-text',
  danger: 'text-danger-text',
  info: 'text-info-text'
}

export function StatusBadge({
  label,
  tone = 'neutral',
  className
}: {
  label: string
  tone?: StatusTone
  className?: string
}) {
  return (
    <View
      className={cn(
        'h-5 flex-row items-center self-start rounded-sm px-1.5',
        STATUS_FILL[tone],
        className
      )}
    >
      <Text
        variant="caption"
        weight="medium"
        tone="inherit"
        className={STATUS_TEXT[tone]}
        numberOfLines={1}
      >
        {label}
      </Text>
    </View>
  )
}
