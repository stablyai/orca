import {
  atom,
  Button,
  Callout,
  Card,
  EmptyState,
  Heading,
  Input,
  KeyValue,
  plugin,
  read,
  Row,
  Select,
  set,
  Stack,
  Table,
  Text
} from 'orca'
import { OrgSwitcher, watchOrgSwitcher } from './org-switcher'
import { Inspector } from './panel-inspector'
import { PanelActions, resetActions } from './panel-actions'
import { panelTable, type TableSort } from './panel-table'
import type { PanelContent, PanelList, PanelRows, PanelSection, PanelSummary } from './panels-protocol'

const TICK_MS = 1000

const list = atom<PanelList | null>(null)
const selected = atom('')
const content = atom<PanelContent | null>(null)
const query = atom('')
const sort = atom<TableSort | null>(null)
const row = atom('')
const notice = atom('')
let loading = ''
let loadedAt = 0

async function load(): Promise<void> {
  const name = read(selected)
  // A slow script must not stack runs.
  if (!name || loading === name) {
    return
  }
  loading = name
  let next: PanelContent
  try {
    next = await plugin.request('panel-content', { name })
  } catch {
    next = { rows: null, data: null, error: 'The plugin worker did not answer' }
  }
  if (loading === name) {
    loading = ''
  }
  if (read(selected) === name) {
    loadedAt = Date.now()
    set(content, next)
  }
}

function open(name: string): void {
  set(selected, name)
  set(content, null)
  set(query, '')
  set(sort, null)
  set(row, '')
  set(notice, '')
  resetActions()
  loadedAt = 0
  void load()
}

async function discover(): Promise<void> {
  try {
    set(list, await plugin.request('panels', null))
  } catch {
    set(list, { hub: true, panels: [], problems: ['The plugin worker did not answer'] })
  }
  const panels = read(list)?.panels ?? []
  if (panels.some((panel) => panel.name === read(selected))) {
    await load()
  } else {
    open(panels[0]?.name ?? '')
  }
}

// Hidden component panels are closed, which ends the polling.
export function setup(): void {
  watchOrgSwitcher()
  void discover()
  setInterval(() => {
    const panel = read(list)?.panels.find((entry) => entry.name === read(selected))
    if (panel && Date.now() - loadedAt >= panel.pollSeconds * 1000) {
      void load()
    }
  }, TICK_MS)
}

function RowsTable({
  label,
  table,
  selectable = false
}: {
  label: string
  table: PanelRows
  selectable?: boolean
}) {
  const { columns, rows, keys } = panelTable(table, read(query), read(sort))
  const position = keys.indexOf(read(row))
  return (
    <Table
      label={label}
      columns={columns}
      rows={rows}
      sort={read(sort) ?? undefined}
      emptyText="No rows"
      maxHeight="lg"
      selectionMode={selectable ? 'single' : 'none'}
      selected={selectable && position !== -1 ? [String(position)] : []}
      onSelectionChange={(event) => set(row, keys[Number(event.keys[0])] ?? '')}
      onSortChange={(next) => set(sort, next)}
    />
  )
}

function Section({ section, label }: { section: PanelSection; label: string }) {
  const title = section.title || label
  return (
    <Card title={section.title}>
      <Stack gap="sm">
        {section.counters.length > 0 ? (
          <Row gap="md" wrap>
            {section.counters.map((counter) => (
              <Stack key={counter.label} gap="xs">
                <Heading>{String(counter.value)}</Heading>
                <Text muted size="sm">
                  {counter.label}
                </Text>
              </Stack>
            ))}
          </Row>
        ) : null}
        {section.fields.length > 0 ? (
          <KeyValue
            items={section.fields.map((field) => ({
              label: field.label || '-',
              value: field.value
            }))}
          />
        ) : null}
        {section.table ? <RowsTable label={title} table={section.table} /> : null}
      </Stack>
    </Card>
  )
}

// A panel with a cost has no schedule, so this press is the only thing that spends.
async function fetchNow(name: string): Promise<void> {
  set(notice, '')
  try {
    const { started } = await plugin.request('panel-fetch', { name })
    if (!started) {
      set(notice, 'Two fetches are already running. Try again shortly.')
      return
    }
  } catch {
    set(notice, 'The plugin worker did not answer')
    return
  }
  await load()
}

function FetchState({ panel }: { panel: PanelSummary }) {
  const state = read(content)?.fetch
  return (
    <Stack gap="xs">
      {panel.cost ? (
        <Row gap="sm" wrap>
          <Button disabled={state?.running} onPress={() => void fetchNow(panel.name)}>
            Fetch
          </Button>
          <Text muted size="sm">{`Uses ${panel.cost}. Never fetched automatically.`}</Text>
        </Row>
      ) : null}
      {read(notice) ? <Text muted>{read(notice)}</Text> : null}
      {state?.running ? (
        <Text muted size="sm">
          Fetching
        </Text>
      ) : state?.at ? (
        <Text muted size="sm">{`Fetched ${new Date(state.at).toLocaleTimeString()}`}</Text>
      ) : null}
      {state?.error ? <Callout tone="warning" title={state.error} /> : null}
    </Stack>
  )
}

function Content({ panel }: { panel: PanelSummary }) {
  const { label } = panel
  const actions = panel.actions ?? []
  const current = read(content)
  if (!current) {
    return <Text muted>Loading</Text>
  }
  const { rows, data, error } = current
  // A row that left the output can no longer be acted on.
  const target = rows?.rows.some((entry) => entry.key === read(row)) ? read(row) : ''
  return (
    <Stack gap="sm">
      {error ? <Callout tone="danger" title={error} /> : null}
      <Inspector failures={current.failures ?? []} />
      {data?.sections.map((section) => (
        <Section key={section.title ?? ''} section={section} label={label} />
      ))}
      {rows ? (
        <Stack gap="sm">
          <Input label="Search" labelHidden type="search" placeholder="Search" value={read(query)}
            onChange={(value) => set(query, value)} />
          <RowsTable
            label={label}
            table={rows}
            selectable={actions.some((action) => action.scope === 'row')}
          />
        </Stack>
      ) : null}
      {actions.length > 0 ? <PanelActions panel={panel} row={target} reload={load} /> : null}
      {rows?.truncated || data?.truncated ? <Text muted>Output was cut to fit</Text> : null}
    </Stack>
  )
}

export default function Panel() {
  const found = read(list)
  if (!found) {
    return <Text muted>Loading</Text>
  }
  const panel = found.panels.find((entry) => entry.name === read(selected))
  return (
    <Stack gap="md">
      <OrgSwitcher />
      <Row justify="between" gap="sm" wrap>
        <Heading>Panels</Heading>
        <Button onPress={() => void discover()}>Refresh</Button>
      </Row>
      {found.problems.map((problem) => (
        <Callout key={problem} tone="warning" title={problem} />
      ))}
      {panel ? (
        <Stack gap="sm">
          <Select
            label="Panel"
            labelHidden
            value={panel.name}
            options={found.panels.map((entry) => ({ value: entry.name, label: entry.label }))}
            onChange={open}
          />
          {panel.error ? <Callout tone="warning" title={panel.error} /> : null}
          <FetchState panel={panel} />
          <Content panel={panel} />
        </Stack>
      ) : (
        <EmptyState
          title={found.hub ? 'No panels' : 'No hub selected'}
          icon="blocks"
        />
      )}
    </Stack>
  )
}
