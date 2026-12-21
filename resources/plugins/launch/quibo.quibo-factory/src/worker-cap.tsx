import { Badge, Callout, Heading, Row, Stack, Text } from 'orca'
import type { Workers } from './workers-protocol'

type Counts = NonNullable<Workers['list']>

/** The Workers heading: working agents against the org cap, idle or done ones apart. */
export function WorkerCap({ list, max, capSet }: { list: Counts; max: number; capSet: boolean }) {
  const over = list.working > max
  const notes = [
    `${list.idle} idle or done`,
    capSet ? null : `Default cap of ${max}; set maxConcurrent for this organisation`
  ]
  return (
    <Stack gap="sm">
      <Row justify="between">
        <Heading>Workers</Heading>
        <Badge tone={over ? 'warning' : 'neutral'}>{`${list.working}/${max} working`}</Badge>
      </Row>
      <Text muted size="sm">
        {notes.filter(Boolean).join(' · ')}
      </Text>
      {over ? (
        <Callout tone="warning" title={`Over the cap: ${list.working} working, cap ${max}`}>
          <Text>{`Working agents exceed this organisation's cap by ${list.working - max}.`}</Text>
        </Callout>
      ) : null}
    </Stack>
  )
}
