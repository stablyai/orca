import { Badge, Button, plugin, Row, Text } from 'orca'

type Props = { sample?: boolean; error?: string | null; reload: () => Promise<void> }

async function turn(on: boolean, reload: Props['reload']): Promise<void> {
  await plugin.request('sample-data', { on })
  await reload()
}

/** Labels sample data, or offers it when the factory data cannot be read. */
export function SampleNotice({ sample, error, reload }: Props) {
  if (sample) {
    return (
      <Row wrap gap="xs">
        <Badge>Sample data</Badge>
        <Text size="xs" muted>
          Invented examples, not your factory. Nothing is sent or saved.
        </Text>
        <Button variant="ghost" onPress={() => void turn(false, reload)}>
          Turn off sample data
        </Button>
      </Row>
    )
  }
  return error ? (
    <Row justify="start">
      <Button onPress={() => void turn(true, reload)}>Show sample data</Button>
    </Row>
  ) : null
}
