import { Text } from '../../ui/components/Text'

/** A bot worker line's other agents as "+N" right after its title. Its own piece so the look can change alone. */
export function BotLineAgentMore({ others, needsYou }: { others: number; needsYou: boolean }) {
  return (
    <Text variant="footnote" tone={needsYou ? 'warning' : 'muted'} className="tabular-nums">
      +{others}
    </Text>
  )
}
