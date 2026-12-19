import { Callout, Stack, Text } from 'orca'

export type Budget = {
  lines: string[]
  more: number
  routes: string[]
  advice: string | null
  sample: boolean
}

export function BudgetBanner({ budget }: { budget: Budget | null }) {
  if (!budget || budget.lines.length === 0) {
    return null
  }
  return (
    <Callout tone="warning" title={budget.sample ? 'Spending tier crossed (sample data)' : 'Spending tier crossed'}>
      <Stack gap="xs">
        {budget.lines.map((line) => (
          <Text key={line} size="xs">
            {line}
          </Text>
        ))}
        {budget.more > 0 ? <Text size="xs" muted>{`${budget.more} more`}</Text> : null}
        {budget.routes.map((route) => (
          <Text key={route} size="xs">
            {route}
          </Text>
        ))}
        {budget.advice ? <Text size="xs">{budget.advice}</Text> : null}
      </Stack>
    </Callout>
  )
}
