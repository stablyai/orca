import { atom, Badge, Heading, plugin, read, Row, set, Stack, Text } from 'orca'
import { COLUMNS } from './columns'
import { startLiveReload } from './live-reload'
import type { NeedsOmar } from './needs-omar-protocol'
import { watchOrganisation } from './org-switch'
import { OrgSwitcher, watchOrgSwitcher } from './org-switcher'
import { OutageBanner, watchOutage } from './outage-banner'
import type { Board } from './protocol'
import { SampleNotice } from './sample-notice'

const POLL_MS = 10_000
// The sidebar only previews the queue; the Factory view lists all of it.
const VISIBLE_ITEMS = 5

const board = atom<Board | null>(null)
const queue = atom<NeedsOmar | null>(null)

async function load(): Promise<void> {
  const silent = 'The plugin worker did not answer'
  const [tickets, needs] = await Promise.all([
    plugin
      .request('tickets', null)
      .catch(() => ({ columns: null, unmapped: [], error: silent })),
    plugin.request('needs-omar', null).catch(() => ({ items: [], total: 0, warnings: [silent] }))
  ])
  set(board, tickets)
  set(queue, needs)
}

export function setup(): void {
  watchOrgSwitcher()
  watchOrganisation(() => {
    set(board, null)
    set(queue, null)
    return load()
  })
  watchOutage(load)
  void load()
  startLiveReload(load, () => plugin.request('tickets-revision', null), POLL_MS)
}

function Counts({ columns }: { columns: NonNullable<Board['columns']> }) {
  return (
    <Row justify="start" wrap gap="xs">
      {COLUMNS.map((column) => (
        <Badge key={column.id}>{`${column.title} ${columns[column.id].length}`}</Badge>
      ))}
    </Row>
  )
}

function NeedsYou({ needs }: { needs: NeedsOmar }) {
  const hidden = needs.total - Math.min(needs.items.length, VISIBLE_ITEMS)
  return (
    <Stack gap="sm">
      <Heading>{`Needs you (${needs.total})`}</Heading>
      {needs.total === 0 && needs.warnings.length === 0 ? (
        <Text muted>Nothing is waiting on you.</Text>
      ) : null}
      {needs.items.slice(0, VISIBLE_ITEMS).map((item) => (
        <Stack key={item.key} gap="xs">
          <Text size="sm" weight="medium">
            {item.title}
          </Text>
          <Text size="xs" muted>
            {item.detail}
          </Text>
        </Stack>
      ))}
      {hidden > 0 ? <Text size="xs" muted>{`${hidden} more in the Factory.`}</Text> : null}
      {needs.warnings.map((warning) => (
        <Text key={warning} muted>
          {warning}
        </Text>
      ))}
    </Stack>
  )
}

export default function FactoryGlancePanel() {
  const current = read(board)
  const needs = read(queue)
  return (
    <Stack gap="md">
      {current?.sample ? null : <OrgSwitcher />}
      <OutageBanner />
      <SampleNotice sample={current?.sample} error={current?.error} reload={load} />
      {current?.error ? <Text muted>{current.error}</Text> : null}
      {current?.columns ? <Counts columns={current.columns} /> : null}
      {needs ? <NeedsYou needs={needs} /> : <Text muted>Loading...</Text>}
    </Stack>
  )
}
