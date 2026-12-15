import { ScrollView, Text, View } from 'react-native'
import { BottomDrawer } from '../../../../components/bottom-drawer/BottomDrawer'
import { SheetHeader } from '../../../../components/nav-bar/SheetHeader'
import { spacing, type } from '../../../../theme/mobile-theme'
import { themedStyleSheet, useThemedStyles } from '../../../../theme/themed-styles'

/** A subagent's sheet: its whole answer (or what it is doing), then its role, where it ran and its tokens. */
export function MobileNativeChatSubagentSheet({
  visible,
  onClose,
  title,
  subtitle,
  text,
  facts
}: {
  visible: boolean
  onClose: () => void
  title: string
  subtitle: string
  text: string
  facts: string
}): React.JSX.Element {
  const styles = useThemedStyles(stylesSheet)
  return (
    <BottomDrawer visible={visible} onClose={onClose}>
      <SheetHeader title={title} subtitle={subtitle || undefined} onClose={onClose} />
      <ScrollView style={styles.scroll} contentContainerStyle={styles.body}>
        {text ? (
          <Text selectable style={styles.text}>
            {text}
          </Text>
        ) : null}
        {facts ? <Text style={styles.facts}>{facts}</Text> : null}
        <View style={styles.end} />
      </ScrollView>
    </BottomDrawer>
  )
}

const stylesSheet = themedStyleSheet((colors) => ({
  scroll: { maxHeight: 480 },
  body: { paddingHorizontal: spacing.lg, gap: spacing.sm },
  text: { ...type.body, color: colors.textPrimary },
  facts: { ...type.footnote, color: colors.textMuted },
  end: { height: spacing.lg }
}))
