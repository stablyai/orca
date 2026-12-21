import { Badge, Callout, Heading, Row, Stack, Text } from 'orca'
import type { CapSource, Workers } from './workers-protocol'

type Counts = NonNullable<Workers['list']>

/** The Workers heading: working agents against the org cap, idle or done ones apart. */
function capNote(source: CapSource, max: number): string {
  if (source.kind === 'engine') {
    return `Cap from ${source.machine}'s dispatcher`
  }
  return source.kind === 'org'
    ? "Cap from this organisation's maxConcurrent"
    : `Default cap of ${max}; set maxConcurrent for this organisation`
}

export function WorkerCap({
  list,
  max,
  capSource
}: {
  list: Counts
  max: number
  capSource: CapSource
}) {
  const over = list.working > max
  const notes = [`${list.idle} idle or done`, capNote(capSource, max)]
  return (
    <Stack gap="sm">
      <Row justify="between">
        <Heading>Workers</Heading>
        <Badge tone={over ? 'warning' : 'neutral'}>{`${list.working}/${max} working`}</Badge>
      </Row>
      <Text muted size="sm">
        {notes.join(' · ')}
      </Text>
      {over ? (
        <Callout tone="warning" title={`Over the cap: ${list.working} working, cap ${max}`}>
          <Text>{`Working agents exceed the cap by ${list.working - max}.`}</Text>
        </Callout>
      ) : null}
    </Stack>
  )
}
