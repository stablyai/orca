import { ChevronRight, Folder } from 'lucide-react-native'
import { Pressable, StyleSheet, Text, View } from 'react-native'
import { DisclosureChevron } from '../components/list/DisclosureChevron'
import { useMobileTranslation } from '../i18n/use-mobile-translation'
import { spacing, type } from '../theme/mobile-theme'
import { themedStyleSheet, useThemedStyles } from '../theme/themed-styles'
import { useMobileColors } from '../theme/use-mobile-color-scheme'
import type { MobileBotFolderRowFacts } from './host-bot-row-facts'
import { mobileBotTreeInset } from './mobile-bot-tree-depth'

export function MobileBotFolderRow({
  facts,
  depth,
  divider,
  onToggle
}: {
  facts: MobileBotFolderRowFacts
  depth: number
  divider: boolean
  onToggle: () => void
}) {
  const colors = useMobileColors()
  const styles = useThemedStyles(stylesSheet)
  const t = useMobileTranslation()
  const label = facts.expanded
    ? t('bots.folders.collapse', 'Collapse {{name}}', { name: facts.name })
    : t('bots.folders.expand', 'Expand {{name}}', { name: facts.name })
  return (
    <Pressable
      onPress={facts.hasChildren ? onToggle : undefined}
      disabled={!facts.hasChildren}
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={{ expanded: facts.expanded }}
      aria-expanded={facts.expanded}
      style={({ pressed }) => [styles.press, pressed && styles.pressed]}
    >
      {divider ? <View style={styles.divider} /> : null}
      <View style={[styles.row, { paddingLeft: mobileBotTreeInset(depth) }]}>
        <View style={styles.chevron}>
          {facts.hasChildren ? (
            <DisclosureChevron expanded={facts.expanded} collapsedDeg={0} expandedDeg={90}>
              <ChevronRight size={12} color={colors.textMuted} />
            </DisclosureChevron>
          ) : null}
        </View>
        <Folder size={16} color={colors.textSecondary} />
        <Text numberOfLines={1} style={styles.name}>
          {facts.name}
        </Text>
      </View>
    </Pressable>
  )
}

const stylesSheet = themedStyleSheet((colors) => ({
  press: { minHeight: 44 },
  row: {
    minHeight: 44,
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm,
    paddingRight: spacing.lg
  },
  divider: {
    position: 'absolute',
    top: 0,
    right: 0,
    left: spacing.lg,
    height: StyleSheet.hairlineWidth,
    backgroundColor: colors.separator
  },
  chevron: { width: 16, alignItems: 'center', justifyContent: 'center' },
  name: {
    ...type.sectionHeader,
    flex: 1,
    fontWeight: '600',
    color: colors.textSecondary
  },
  pressed: { backgroundColor: colors.translucentFill }
}))
