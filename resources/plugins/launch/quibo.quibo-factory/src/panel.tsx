import { Badge, Heading, Row, Stack, Text } from 'orca'
import { COLUMNS } from './columns'

export default function Panel() {
  return (
    <Stack gap="md">
      <Heading>Kanban</Heading>
      {COLUMNS.map((column) => (
        <Stack key={column.id} gap="xs">
          <Row justify="between">
            <Text>{column.title}</Text>
            <Badge>0</Badge>
          </Row>
          <Text tone="muted">No tickets</Text>
        </Stack>
      ))}
    </Stack>
  )
}
