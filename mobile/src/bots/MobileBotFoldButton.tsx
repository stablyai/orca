import type { ReactNode } from 'react'
import { ChevronDown, ChevronRight } from 'lucide-react-native'
import { Pressable } from 'react-native'
import { useMobileTranslation } from '../i18n/use-mobile-translation'
import { spacing } from '../theme/mobile-theme'
import { themedStyleSheet, useThemedStyles } from '../theme/themed-styles'
import { useMobileColors } from '../theme/use-mobile-color-scheme'
import { toggleMobileBotSidebarFold } from './bot-sidebar-fold-store'
import type { MobileBotGroupRowFacts } from './host-bot-row-facts'

export function MobileBotFoldButton({
  label,
  expanded,
  onPress,
  children
}: {
  label: string
  expanded: boolean
  onPress: () => void
  children: ReactNode
}) {
  const styles = useThemedStyles(stylesSheet)
  return (
    <Pressable
      onPress={(event) => {
        event.stopPropagation()
        onPress()
      }}
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={{ expanded }}
      aria-expanded={expanded}
      style={styles.fold}
    >
      {children}
    </Pressable>
  )
}

export function MobileBotGroupFoldButton({
  facts,
  name
}: {
  facts: MobileBotGroupRowFacts
  name: string
}) {
  const colors = useMobileColors()
  const t = useMobileTranslation()
  const { expanded, hostKey, foldKey } = facts
  if (expanded === undefined || hostKey === undefined || foldKey === undefined) {
    return null
  }
  return (
    <MobileBotFoldButton
      label={
        expanded
          ? t('bots.groups.collapse', 'Collapse {{name}}', { name })
          : t('bots.groups.expand', 'Expand {{name}}', { name })
      }
      expanded={expanded}
      onPress={() => toggleMobileBotSidebarFold(hostKey, foldKey)}
    >
      {expanded ? (
        <ChevronDown size={14} color={colors.textMuted} />
      ) : (
        <ChevronRight size={14} color={colors.textMuted} />
      )}
    </MobileBotFoldButton>
  )
}

const stylesSheet = themedStyleSheet(() => ({
  fold: {
    minWidth: 44,
    minHeight: 44,
    marginVertical: -12,
    flexDirection: 'row',
    gap: spacing.xs,
    alignItems: 'center',
    justifyContent: 'flex-end'
  }
}))
