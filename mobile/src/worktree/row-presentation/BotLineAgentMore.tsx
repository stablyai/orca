import { Text } from 'react-native'
import { agentRowStateDecaysAfter } from '../../../../src/shared/agent-status/presentation/agent-row-decay-state'
import { botLineAgentNeedsYou } from '../../../../src/shared/bots/sidebar/bot-sidebar-workspaces'
import type { RuntimeWorktreeAgentRow } from '../../../../src/shared/worktree/catalog/runtime-worktree-contracts'
import { useSharedNowSnapshot } from '../../hooks/use-now'
import { agentDotState } from '../agent-lineage/agent-row-display'
import { typography } from '../../theme/mobile-theme'
import { themedStyleSheet, useThemedStyles } from '../../theme/themed-styles'

/** A bot worker line's other agents as "+N" right after its title. Its own piece so the look can change alone. */
export function BotLineAgentMore({ agents }: { agents: readonly RuntimeWorktreeAgentRow[] }) {
  const needsYou = useSharedNowSnapshot(
    30_000,
    (now) => agents.some((agent) => botLineAgentNeedsYou(agentDotState(agent, now))),
    agents.some(
      (agent) => botLineAgentNeedsYou(agent.state) && agentRowStateDecaysAfter(agent) !== undefined
    )
  )
  const styles = useThemedStyles(stylesSheet)
  return <Text style={[styles.more, needsYou && styles.needsYou]}>+{agents.length}</Text>
}

const stylesSheet = themedStyleSheet((colors) => ({
  more: { fontSize: typography.metaSize, color: colors.textMuted, fontVariant: ['tabular-nums'] },
  needsYou: { color: colors.statusAmber }
}))
