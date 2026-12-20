import {
  atom,
  Button,
  Callout,
  Card,
  Heading,
  Input,
  plugin,
  read,
  Row,
  Select,
  set,
  Stack,
  Text
} from 'orca'
import { OrgSwitcher, watchOrgSwitcher } from './org-switcher'
import { watchOrganisation } from './org-switch'
import { SampleNotice } from './sample-notice'
import type { BudgetChange, BudgetSummary, BudgetsView, DoctorCap } from './budgets-protocol'

const view = atom<BudgetsView | null>(null)
const failure = atom('')
const busy = atom(false)
const picked = atom('')
// Unsaved field text, keyed by field.
const fields = atom<Record<string, string>>({})

const type = (key: string) => (value: string) => set(fields, { ...read(fields), [key]: value })
const field = (key: string, saved = '') => read(fields)[key] ?? saved
const scopeKey = (scope: BudgetSummary['scope']) => `${scope.kind}:${scope.id ?? ''}`
// An empty field is not zero: a zero limit stops every cloud claim.
const number = (text: string) => (text.trim() ? Number(text) : Number.NaN)

async function attempt(run: () => Promise<void>): Promise<void> {
  if (read(busy)) {
    return
  }
  set(busy, true)
  try {
    await run()
  } catch {
    set(failure, 'The plugin worker did not answer')
  } finally {
    set(busy, false)
  }
}

async function load(): Promise<void> {
  set(view, await plugin.request('budgets', null))
}

function refresh(): void {
  set(failure, '')
  set(fields, {})
  void attempt(load)
}

function save(change: BudgetChange, card: string): void {
  const organisation = read(view)?.organisation
  if (!organisation) {
    return
  }
  void attempt(async () => {
    const { error } = await plugin.request('budgetSave', { ...change, organisation })
    set(failure, error ?? '')
    if (!error) {
      // Other cards may hold edits that are not saved yet.
      const others = Object.entries(read(fields)).filter(([key]) => !key.startsWith(`${card}:`))
      set(fields, Object.fromEntries(others))
      await load()
    }
  })
}

function saveBudget(
  card: string,
  scope: BudgetSummary['scope'],
  tierText: string,
  limitText: string
): void {
  const tiers = tierText.split(',').filter((part) => part.trim()).map(number)
  const limit = number(limitText)
  if (!Number.isFinite(limit) || tiers.some((tier) => !Number.isFinite(tier))) {
    set(failure, 'Enter numbers. Separate warning tiers with commas.')
    return
  }
  save({ action: 'budget', scope, tiers, limit }, card)
}

function budgetFields(key: string, tiers: string, limit: string) {
  return (
    <Stack gap="xs">
      <Input
        label="Warning tiers"
        value={field(`${key}:tiers`, tiers)}
        onChange={type(`${key}:tiers`)}
      />
      <Input
        label="Hard stop (cloud machines only)"
        value={field(`${key}:limit`, limit)}
        onChange={type(`${key}:limit`)}
      />
    </Stack>
  )
}

function budgetCard(budget: BudgetSummary, sample?: boolean) {
  const key = scopeKey(budget.scope)
  const tiers = budget.tiers.join(', ')
  const limit = String(budget.limit)
  return (
    <Card key={key}>
      <Stack gap="xs">
        <Row wrap justify="between">
          <Text>{budget.name}</Text>
          <Text muted>{`${budget.spent} of ${budget.limit} spent`}</Text>
        </Row>
        {budgetFields(key, tiers, limit)}
        <Button
          disabled={read(busy) || sample}
          onPress={() =>
            saveBudget(
              key,
              budget.scope,
              field(`${key}:tiers`, tiers),
              field(`${key}:limit`, limit)
            )
          }
        >
          Save budget
        </Button>
      </Stack>
    </Card>
  )
}

function newBudgetCard(targets: BudgetsView['targets'], sample?: boolean) {
  const target = targets.find((candidate) => scopeKey(candidate) === read(picked)) ?? targets[0]
  if (!target) {
    return null
  }
  return (
    <Card>
      <Stack gap="xs">
        <Heading>Add budget</Heading>
        <Select
          label="Applies to"
          value={scopeKey(target)}
          options={targets.map((scope) => ({ value: scopeKey(scope), label: scope.name }))}
          onChange={(value) => set(picked, value)}
        />
        {budgetFields('new', '', '')}
        <Button
          disabled={read(busy) || sample || !field('new:limit').trim()}
          onPress={() =>
            saveBudget(
              'new',
              { kind: target.kind, id: target.id },
              field('new:tiers'),
              field('new:limit')
            )
          }
        >
          Add budget
        </Button>
      </Stack>
    </Card>
  )
}

const CAP_FIELDS: { key: keyof DoctorCap; label: string }[] = [
  { key: 'maxConcurrent', label: 'Doctors at the same time' },
  { key: 'maxPerWindow', label: 'Doctor runs per window' },
  { key: 'windowMinutes', label: 'Window in minutes' }
]

function saveDoctorCap(cap: DoctorCap): void {
  if (!Object.values(cap).every(Number.isFinite)) {
    set(failure, 'Enter numbers in all doctor cap fields.')
    return
  }
  save({ action: 'doctor', ...cap }, 'doctor')
}

function doctorCard(cap: DoctorCap, sample?: boolean) {
  const value = (key: keyof DoctorCap) => field(`doctor:${key}`, String(cap[key]))
  return (
    <Card>
      <Stack gap="xs">
        <Heading>Doctor cap</Heading>
        {CAP_FIELDS.map(({ key, label }) => (
          <Input key={key} label={label} value={value(key)} onChange={type(`doctor:${key}`)} />
        ))}
        <Button
          disabled={read(busy) || sample}
          onPress={() =>
            saveDoctorCap({
              maxConcurrent: number(value('maxConcurrent')),
              maxPerWindow: number(value('maxPerWindow')),
              windowMinutes: number(value('windowMinutes'))
            })
          }
        >
          Save doctor cap
        </Button>
      </Stack>
    </Card>
  )
}

export function setup(): void {
  watchOrgSwitcher()
  watchOrganisation(() => {
    set(view, null)
    set(fields, {})
    set(picked, '')
    set(failure, '')
    return load()
  })
  void attempt(load)
}

export default function Panel() {
  const current = read(view)
  return (
    <Stack gap="md">
      <OrgSwitcher />
      <Row justify="between">
        <Heading>Budgets</Heading>
        <Button variant="ghost" onPress={refresh}>
          Refresh
        </Button>
      </Row>
      <SampleNotice
        sample={current?.sample}
        error={current?.error}
        reload={() => {
          set(fields, {})
          return load()
        }}
      />
      {read(failure) ? <Callout tone="danger">{read(failure)}</Callout> : null}
      {current?.error ? <Text tone="warning">{current.error}</Text> : null}
      {current && !current.organisation && !current.error ? (
        <Text muted>Set the engine URL and token file in the plugin settings.</Text>
      ) : null}
      {current?.organisation ? (
        <Text muted>
          Warning tiers never stop work. The hard stop blocks new claims on cloud machines only. Only
          owners and admins can save changes.
        </Text>
      ) : null}
      {current?.budgets.map((budget) => budgetCard(budget, current.sample))}
      {current?.organisation ? newBudgetCard(current.targets, current.sample) : null}
      {current?.doctor ? doctorCard(current.doctor, current.sample) : null}
    </Stack>
  )
}
