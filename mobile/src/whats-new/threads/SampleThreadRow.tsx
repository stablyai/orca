import { View } from 'react-native'
import { agentRowGlyph } from '../../agents/agent-row-glyph'
import { agentRowSlot } from '../../agents/agent-row-slot'
import { MobileAgentSimpleRowContent } from '../../agents/MobileAgentSimpleRowContent'
import { AgentSpinner } from '../../agents/presentation/AgentSpinner'
import { homeListStylesSheet } from '../../home/home-list-styles'
import { useThemedStyles } from '../../theme/themed-styles'
import type { SampleThread } from './sample-threads'

const noWorkers = () => {}

/** A Threads row as the list draws it, without its press, menu and swipe. */
export function SampleThreadRow({ thread }: { thread: SampleThread }) {
  const styles = useThemedStyles(homeListStylesSheet)
  const { row, origin } = thread
  const slot = agentRowSlot(row)
  const glyph = agentRowGlyph(row, true, slot)
  return (
    <View style={styles.row}>
      <View style={styles.status}>
        <AgentSpinner status={glyph === 'inactive' ? null : glyph} largeQuestion />
      </View>
      <MobileAgentSimpleRowContent
        row={row}
        footer="workspace"
        onToggleWorkers={noWorkers}
        computer={null}
        slot={slot}
        origin={origin}
      />
    </View>
  )
}
