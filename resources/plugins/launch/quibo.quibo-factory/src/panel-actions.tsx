import { atom, Button, Callout, Card, plugin, read, RelativeTime, Row, set, Stack, Text } from 'orca'
import type { PanelAction, PanelAuditEntry, PanelSummary } from './panels-protocol'

type Pending = { name: string; action: PanelAction; row: string }

const asking = atom<Pending | null>(null)
const acting = atom<Pending | null>(null)
const result = atom<{ name: string; output: string; error: string | null } | null>(null)
const audit = atom<PanelAuditEntry[]>([])

export function resetActions(): void {
  set(asking, null)
  set(result, null)
  void loadAudit()
}

async function loadAudit(): Promise<void> {
  try {
    set(audit, await plugin.request('panel-audit', null))
  } catch {
    // The list is history only; the next run reads it again.
  }
}

async function run(pending: Pending, reload: () => Promise<void>): Promise<void> {
  if (read(acting)) {
    return
  }
  const { name, action, row } = pending
  set(asking, null)
  set(result, null)
  set(acting, pending)
  try {
    const reply = await plugin.request('panel-run', { name, action: action.key, row })
    set(result, { name, ...reply })
  } catch {
    set(result, { name, output: '', error: 'The plugin worker did not answer' })
  }
  set(acting, null)
  await Promise.all([loadAudit(), reload()])
}

export function PanelActions({
  panel,
  row,
  reload
}: {
  panel: PanelSummary
  row: string
  reload: () => Promise<void>
}) {
  const busy = read(acting)
  const pending = read(asking)
  const last = read(result)
  const history = read(audit).filter((entry) => entry.panel === panel.name)
  return (
    <Stack gap="sm">
      <Row gap="xs" wrap>
        {(panel.actions ?? []).map((action) => (
          <Button
            key={action.key}
            tone={action.danger ? 'danger' : 'neutral'}
            disabled={busy !== null || (action.scope === 'row' && !row)}
            onPress={() =>
              set(asking, { name: panel.name, action, row: action.scope === 'row' ? row : '' })
            }
          >
            {action.label}
          </Button>
        ))}
      </Row>
      {busy ? <Text muted>{`Running ${busy.action.label}`}</Text> : null}
      {pending && pending.name === panel.name ? (
        <Card
          title={`${pending.action.label}?`}
          description={pending.row ? `Row ${pending.row}` : `Runs on ${panel.label}`}
        >
          <Row gap="xs">
            <Button
              tone={pending.action.danger ? 'danger' : 'neutral'}
              disabled={busy !== null}
              onPress={() => void run(pending, reload)}
            >
              Confirm
            </Button>
            <Button onPress={() => set(asking, null)}>Cancel</Button>
          </Row>
        </Card>
      ) : null}
      {last && last.name === panel.name ? (
        <Callout tone={last.error ? 'danger' : 'neutral'} title={last.error ?? (last.output || 'Done')} />
      ) : null}
      {history.map((entry) => (
        <Row key={`${entry.at}:${entry.action}`} justify="between" gap="sm">
          <Text size="sm" tone={entry.error === null ? 'neutral' : 'danger'} truncate>
            {`${entry.action} ${entry.row}${entry.error === null ? '' : `: ${entry.error}`}`}
          </Text>
          <RelativeTime at={entry.at} />
        </Row>
      ))}
    </Stack>
  )
}
