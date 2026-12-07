import type React from 'react'
import { Pressable, Text } from 'react-native'
import { ChevronDown, ChevronRight } from 'lucide-react-native'
import { spacing, type } from '../theme/mobile-theme'
import { themedStyleSheet, useThemedStyles } from '../theme/themed-styles'
import { useMobileColors } from '../theme/use-mobile-color-scheme'

/** A bot or group row's fold chevron, which opens what lists under it without opening the row.
 *  Folded, it shows what is hidden: a live status, then how many. */
export function MobileBotRowFold({
  open,
  label,
  count = 0,
  leading,
  onToggle
}: {
  open: boolean
  label: string
  count?: number
  leading?: React.ReactNode
  onToggle: () => void
}) {
  const colors = useMobileColors()
  const styles = useThemedStyles(stylesSheet)
  const Chevron = open ? ChevronDown : ChevronRight
  return (
    <Pressable
      onPress={(event) => {
        event.stopPropagation()
        onToggle()
      }}
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={{ expanded: open }}
      aria-expanded={open}
      style={styles.fold}
    >
      {open ? null : (
        <>
          {leading}
          {count > 0 ? <Text style={styles.count}>{count}</Text> : null}
        </>
      )}
      <Chevron size={14} color={colors.textMuted} />
    </Pressable>
  )
}

const stylesSheet = themedStyleSheet((colors) => ({
  fold: {
    minWidth: 44,
    minHeight: 44,
    marginVertical: -12,
    flexDirection: 'row',
    gap: spacing.xs,
    alignItems: 'center',
    justifyContent: 'flex-end'
  },
  count: { ...type.meta, color: colors.textMuted }
}))
