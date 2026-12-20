import { atom, Button, files, Heading, plugin, read, Row, Select, set, Stack, Table, Text } from 'orca'
import { OrgSwitcher, watchOrgSwitcher } from './org-switcher'
import type { CostGroup, CostRow, Costs } from './costs-protocol'
import { SampleNotice } from './sample-notice'

const GROUPS = [
  { value: 'byAccount', label: 'By account' },
  { value: 'byTicket', label: 'By ticket' },
  { value: 'byDay', label: 'By day' }
]

const costs = atom<Costs | null>(null)
const group = atom<CostGroup>('byAccount')
const note = atom('')
let loading = false

async function load(): Promise<void> {
  if (loading) {
    return
  }
  loading = true
  set(note, 'Reading transcripts')
  try {
    set(costs, await plugin.request('usage', null))
    set(note, '')
  } catch {
    set(note, 'The plugin worker did not answer')
  } finally {
    loading = false
  }
}

async function exportCsv(): Promise<void> {
  try {
    const { name, csv } = await plugin.request('usage-csv', null)
    const data = new TextEncoder().encode(csv)
    const saved = await files.saveAs({ suggestedName: name, mimeType: 'text/csv', data })
    set(note, saved.status === 'saved' ? 'CSV saved' : '')
  } catch {
    set(note, 'Could not export the CSV')
  }
}

export function setup(): void {
  watchOrgSwitcher()
  void load()
}

const COLUMNS = [
  { key: 'name', label: 'Name', minWidth: 'md' as const },
  { key: 'input', label: 'Input', hideBelow: 'md' as const },
  { key: 'output', label: 'Output', hideBelow: 'md' as const },
  { key: 'cached', label: 'Cached', hideBelow: 'md' as const },
  { key: 'total', label: 'Total' },
  { key: 'usd', label: 'USD' },
  { key: 'eur', label: 'EUR', hideBelow: 'md' as const }
]

const count = new Intl.NumberFormat('en', { notation: 'compact', maximumFractionDigits: 1 })

function tableRow(row: CostRow, index: number) {
  // An asterisk marks a cost that misses tokens of an unknown model.
  const mark = row.unpriced > 0 ? '*' : ''
  return {
    key: String(index),
    cells: {
      name: row.key,
      input: count.format(row.input),
      output: count.format(row.output),
      cached: count.format(row.cached),
      total: count.format(row.total),
      usd: `$${row.costUsd.toFixed(2)}${mark}`,
      eur: `€${row.costEur.toFixed(2)}${mark}`
    }
  }
}

export default function Panel() {
  const current = read(costs)
  const selected = read(group)
  const rows = current?.[selected] ?? []
  return (
    <Stack gap="md">
      <OrgSwitcher />
      <Row justify="between">
        <Heading>Costs</Heading>
        <Row gap="xs">
          <Button variant="ghost" onPress={() => void load()}>
            Refresh
          </Button>
          <Button disabled={!current} onPress={() => void exportCsv()}>
            Export CSV
          </Button>
        </Row>
      </Row>
      <SampleNotice sample={current?.sample} reload={load} />
      <Select
        label="Group"
        value={selected}
        options={GROUPS}
        onChange={(value) => set(group, value === 'byTicket' || value === 'byDay' ? value : 'byAccount')}
      />
      {read(note) ? <Text muted>{read(note)}</Text> : null}
      {current?.ticketError ? <Text tone="warning">{current.ticketError}</Text> : null}
      {current?.failed ? (
        <Text tone="warning">{`${current.failed} transcripts could not be read`}</Text>
      ) : null}
      {current ? (
        <Table label="Token and cost rollup" columns={COLUMNS} rows={rows.map(tableRow)} emptyText="No usage found" />
      ) : null}
      {current ? (
        <Text muted size="xs">
          {`Last ${current.days} days of local transcripts, estimated at list prices; 1 USD = ${current.eurPerUsd} EUR. Cached counts cache reads and writes. * excludes models without a known price. A ticket with no local transcript shows the total it reported.`}
        </Text>
      ) : null}
    </Stack>
  )
}
