import { Text, type StyleProp, type TextStyle } from 'react-native'
import { useSharedNow } from '../../hooks/use-now'
import { useMobileTranslation } from '../../i18n/use-mobile-translation'
import { formatTimeAgo } from '../../worktree/agent-lineage/agent-row-display'

/** An agent row's age: the only part of a row the 30 s clock redraws. */
export function AgentRelativeTime(props: { at: number; style?: StyleProp<TextStyle> }) {
  const t = useMobileTranslation()
  const now = useSharedNow(30_000)
  return <Text style={props.style}>{formatTimeAgo(props.at, now, t)}</Text>
}
