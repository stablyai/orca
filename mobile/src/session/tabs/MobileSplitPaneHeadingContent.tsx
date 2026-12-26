import { useContext, useSyncExternalStore } from 'react'
import { View, Text, StyleSheet, type StyleProp, type TextStyle } from 'react-native'
import { AgentStateDot } from '../../agents/presentation/AgentStateDot'
import { spacing } from '../../theme/mobile-theme'
import { MobileSessionTabMark } from './MobileSessionTabMark'
import type { MobileSessionTabSummary } from './mobile-session-tab-rows'
import { MobileSessionTabSummariesContext } from './use-mobile-session-tab-summaries'
import { subscribeToNothing } from '../../../../src/shared/collections/subscribe-to-nothing'

const PANE_MARK_SIZE = 14
const NO_SUMMARIES: readonly MobileSessionTabSummary[] = []
const noSummaries = () => NO_SUMMARIES
/** A split pane heading as desktop draws it: agent state, agent icon, then the pane's own title. */
export function MobileSplitPaneHeadingContent({
  handle,
  fallbackTitle,
  titleStyle
}: {
  handle: string
  fallbackTitle: string
  titleStyle: StyleProp<TextStyle>
}) {
  const channel = useContext(MobileSessionTabSummariesContext)
  // Subscribed here so summary ticks re-render only the heading, not the terminal pane.
  const summaries = useSyncExternalStore(
    channel?.subscribe ?? subscribeToNothing,
    channel?.get ?? noSummaries,
    channel?.get ?? noSummaries
  )
  const row = summaries.find(
    (summary) => summary.tab.type === 'terminal' && summary.tab.terminal === handle
  )
  const dot = row?.dotState && row.dotState !== 'idle' ? row.dotState : undefined
  return (
    <>
      {row ? (
        <View style={styles.marks}>
          {dot ? <AgentStateDot state={dot} decorative /> : null}
          <MobileSessionTabMark row={row} size={PANE_MARK_SIZE} />
        </View>
      ) : null}
      {/* The summary's title is this pane's session title with status glyphs stripped. */}
      <Text numberOfLines={1} style={titleStyle}>
        {row?.title || fallbackTitle}
      </Text>
    </>
  )
}

const styles = StyleSheet.create({
  marks: { flexDirection: 'row', alignItems: 'center', gap: spacing.xs }
})
