import { Pressable, Text, type PressableProps, type StyleProp, type TextStyle } from 'react-native'
import { useTimeAgo } from '../../hooks/use-time-ago'
import { useMobileTranslation } from '../../i18n/use-mobile-translation'
import { useSnoozeTime } from '../threads/use-snooze-time'
import { useAgentSpinnerActive } from './agent-spinner-visibility'

/** An agent's age as words; its reader redraws when the words change, not on every 30 s tick. */
export function useAgentAge(at: number): string {
  const t = useMobileTranslation()
  const active = useAgentSpinnerActive()
  return useTimeAgo(at > 0 ? at : null, t, 30_000, active) ?? ''
}

/** An agent row's age: the only part of a row the 30 s clock redraws. */
export function AgentRelativeTime(props: { at: number; style?: StyleProp<TextStyle> }) {
  const age = useAgentAge(props.at)
  return (
    <Text style={props.style} numberOfLines={1}>
      {age}
    </Text>
  )
}

type AgedLabel = {
  at: number
  snoozedUntil?: number
  spokenLabel: (age: string, until: string) => string
}
/** A row's pressable, whose spoken label carries the current age, and when a snooze ends, without redrawing the row it wraps. */
export function AgentAgedPressable(props: Omit<PressableProps, 'accessibilityLabel'> & AgedLabel) {
  const { at, snoozedUntil, spokenLabel, ...pressable } = props
  const age = useAgentAge(at)
  const until = useSnoozeTime(snoozedUntil)
  return <Pressable {...pressable} accessibilityLabel={spokenLabel(age, until)} />
}
