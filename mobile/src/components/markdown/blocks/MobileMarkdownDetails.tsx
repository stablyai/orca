import { useState, type ReactNode } from 'react'
import { Pressable, Text, View, type StyleProp, type TextStyle } from 'react-native'
import { ChevronRight } from 'lucide-react-native'
import { DisclosureChevron } from '../../list/DisclosureChevron'
import { markdownPressed, stylesSheet } from '../mobile-markdown-styles'
import { ICON_STROKE } from '../../../ui/icon'
import { useUiColors } from '../../../ui/theme/use-ui-colors'
import { useThemedStyles } from '../../../theme/themed-styles'

/** A `<details>` section: closed unless authored `open`, like desktop and GitHub. */
export function MobileMarkdownDetails({
  summary,
  open,
  summaryStyle,
  children
}: {
  summary: ReactNode
  open: boolean
  summaryStyle: StyleProp<TextStyle>
  children: ReactNode
}) {
  const colors = useUiColors()
  const styles = useThemedStyles(stylesSheet)
  const [expanded, setExpanded] = useState(open)
  return (
    <View style={styles.details}>
      <Pressable
        style={({ pressed }) => [styles.detailsSummary, pressed && markdownPressed]}
        onPress={() => setExpanded((value) => !value)}
        accessibilityRole="button"
        accessibilityState={{ expanded }}
      >
        <Text style={[summaryStyle, styles.detailsSummaryText]}>{summary}</Text>
        <DisclosureChevron expanded={expanded} collapsedDeg={0} expandedDeg={90}>
          <ChevronRight size={16} color={colors.mutedForeground} strokeWidth={ICON_STROKE} />
        </DisclosureChevron>
      </Pressable>
      {expanded ? <View style={styles.detailsBody}>{children}</View> : null}
    </View>
  )
}
