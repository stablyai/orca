import { ActivityIndicator, Text, View } from 'react-native'
import { spacing, type } from '../../theme/mobile-theme'
import { themedStyleSheet, useThemedStyles } from '../../theme/themed-styles'
import type { taskItemStateGlyph } from './mobile-tasks-item-state-glyph'

/** A task page's title, with its state and what else one line says of it. */
export function TaskPageHeading(props: {
  title: string
  glyph: ReturnType<typeof taskItemStateGlyph>
  status: string
  busy?: boolean
  facts: readonly (string | null)[]
}) {
  const { glyph, status } = props
  const styles = useThemedStyles(stylesSheet)
  return (
    <View style={styles.heading}>
      <Text style={styles.title} accessibilityRole="header">
        {props.title}
      </Text>
      <View style={styles.meta}>
        {props.busy ? (
          <ActivityIndicator size={14} color={glyph.color} />
        ) : status ? (
          <glyph.icon size={14} color={glyph.color} strokeWidth={2.2} />
        ) : null}
        <Text style={styles.metaText} numberOfLines={1}>
          <Text style={[styles.stateWord, { color: glyph.color }]}>{status}</Text>
          {props.facts.filter(Boolean).map((part) => ` · ${part}`)}
        </Text>
      </View>
    </View>
  )
}

const stylesSheet = themedStyleSheet((colors) => ({
  // The scroll already insets 16, so the title sits at x=16 like the PR and commit titles.
  heading: { paddingTop: spacing.md, gap: spacing.xsm },
  title: { ...type.detailTitle, color: colors.textPrimary },
  // Keeps its line while a sub-issue's status is still being read.
  meta: { flexDirection: 'row', alignItems: 'center', gap: 5, minHeight: 18 },
  metaText: { flexShrink: 1, fontSize: 13, color: colors.textSecondary },
  stateWord: { fontWeight: '600' }
}))
