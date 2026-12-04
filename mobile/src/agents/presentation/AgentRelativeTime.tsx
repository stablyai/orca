import { useCallback } from 'react'
import { Pressable, Text, type PressableProps, type StyleProp, type TextStyle } from 'react-native'
import { useSharedNowSnapshot } from '../../hooks/use-now'
import { useMobileTranslation } from '../../i18n/use-mobile-translation'
import { formatTimeAgo } from '../../worktree/agent-lineage/agent-row-display'

/** An agent's age as words; its reader redraws when the words change, not on every 30 s tick. */
function useAgentAge(at: number): string {
  const t = useMobileTranslation()
  const select = useCallback((now: number) => (at > 0 ? formatTimeAgo(at, now, t) : ''), [at, t])
  return useSharedNowSnapshot(30_000, select)
}

/** An agent row's age: the only part of a row the 30 s clock redraws. */
export function AgentRelativeTime(props: { at: number; style?: StyleProp<TextStyle> }) {
  return <Text style={props.style}>{useAgentAge(props.at)}</Text>
}

type AgedLabel = { at: number; spokenLabel: (age: string) => string }

/** A row's pressable, whose spoken label carries the current age without redrawing the row it wraps. */
export function AgentAgedPressable(props: Omit<PressableProps, 'accessibilityLabel'> & AgedLabel) {
  const { at, spokenLabel, ...pressable } = props
  return <Pressable {...pressable} accessibilityLabel={spokenLabel(useAgentAge(at))} />
}
