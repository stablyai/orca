import { useContext, useSyncExternalStore } from 'react'
import { View, StyleSheet } from 'react-native'
import { AgentStateDot } from '../../agents/presentation/AgentStateDot'
import { spacing } from '../../theme/mobile-theme'
import { MobileSessionTabMark } from './MobileSessionTabMark'
import type { MobileSessionTabSummary } from './mobile-session-tab-rows'
import { MobileSessionTabSummariesContext } from './use-mobile-session-tab-summaries'

const PANE_MARK_SIZE = 14
const NO_SUMMARIES: readonly MobileSessionTabSummary[] = []
const noSummaries = () => NO_SUMMARIES
const noSubscription = () => () => {}

/** A split pane heading's leading marks, as desktop draws them: agent state, then agent icon. */
export function MobileSplitPaneHeadingMark({ handle }: { handle: string }) {
  const channel = useContext(MobileSessionTabSummariesContext)
  // Subscribed here so summary ticks re-render only the heading, not the terminal pane.
  const summaries = useSyncExternalStore(
    channel?.subscribe ?? noSubscription,
    channel?.get ?? noSummaries,
    channel?.get ?? noSummaries
  )
  const row = summaries.find(
    (summary) => summary.tab.type === 'terminal' && summary.tab.terminal === handle
  )
  if (!row) {
    return null
  }
  const dot = row.dotState && row.dotState !== 'idle' ? row.dotState : undefined
  return (
    <View style={styles.marks}>
      {dot ? <AgentStateDot state={dot} decorative /> : null}
      <MobileSessionTabMark row={row} size={PANE_MARK_SIZE} />
    </View>
  )
}

const styles = StyleSheet.create({
  marks: { flexDirection: 'row', alignItems: 'center', gap: spacing.xs }
})
