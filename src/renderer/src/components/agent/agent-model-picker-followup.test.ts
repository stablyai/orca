import { expect, it } from 'vitest'
import { translate } from '@/i18n/i18n'
import type { TuiAgent } from '#shared/agent-launch/catalog/tui-agent'
import type { AgentPickerEntry } from '#shared/agent-launch/picker/agent-launch-picker'
import { agentPickerModelRowKey } from '#shared/agent-launch/picker/agent-launch-picker-groups'
import type { AgentSessionModelOption } from '#shared/agent-session/options/model-catalog/agent-session-model-option'
import { agentModelHomeSections } from './agent-model-home-sections'
import { agentLaunchSetupCatalogState } from './agent-launch-setup-option-rows'
import { agentPickerModelIsFlagOnly } from './picker-catalog/agent-launch-picker-cli-model-catalog'
import { PENDING_GROUP_ROWS, type AgentModelPickerRow } from './AgentModelPickerSection'

function makeModels(count: number): AgentSessionModelOption[] {
  return Array.from({ length: count }, (_, index) => ({
    id: `model-${index + 1}`,
    label: `Model ${index + 1}`,
    isDefault: index === 0,
    efforts: []
  }))
}

function makeEntry(models: AgentSessionModelOption[]): AgentPickerEntry {
  return {
    agent: 'claude',
    label: 'Claude',
    rows: [{ kind: 'chat', agent: 'claude' }],
    surfaces: ['chat', 'terminal'],
    defaultSurface: 'chat',
    terminal: {},
    structured: {},
    catalog: models.length
      ? { origin: 'probe', fetchedAt: 1, listingNamesConfiguredModel: true, models }
      : { origin: 'unknown' },
    catalogRead: 'settled'
  }
}

const noop = (): void => {}
const makeAgentRow = (entry: AgentPickerEntry): AgentModelPickerRow => ({
  key: agentPickerModelRowKey(entry.agent),
  label: entry.label,
  setup: { entry },
  onSelect: noop
})
const makeChoiceRow = (choice: { id: string; label: string }): AgentModelPickerRow => ({
  key: choice.id,
  label: choice.label,
  onSelect: noop
})

it('keeps pending group row count, reserved height, and expand/fold controls stable', () => {
  const pending: ReadonlySet<TuiAgent> = new Set(['claude'])
  const grouped: ReadonlySet<TuiAgent> = new Set(['claude'])
  let toggledFirst: string | undefined
  let toggledGroup: string | undefined
  const build = (
    entry: AgentPickerEntry,
    {
      expanded = new Set<string>(),
      keptModel = 'model-1',
      startModels = new Map<TuiAgent, string | undefined>([['claude', 'model-1']])
    }: {
      expanded?: ReadonlySet<string>
      keptModel?: string
      startModels?: ReadonlyMap<TuiAgent, string | undefined>
    } = {}
  ) =>
    agentModelHomeSections({
      entries: [entry],
      grouped,
      pendingGroups: pending,
      current: { agent: 'claude', model: keptModel },
      kept: { agent: 'claude', model: keptModel },
      startModels,
      expanded,
      choices: [],
      blankTerminal: undefined,
      agentRow: makeAgentRow,
      choiceRow: makeChoiceRow,
      onToggle: (group, firstNew) => {
        toggledGroup = group
        toggledFirst = firstNew
      },
      onPick: noop,
      t: translate
    })[0]

  // 2 arriving models: keeps reservedHeight so the group holds its 4-row slot.
  const two = build(makeEntry(makeModels(2)))
  expect(two?.rows).toHaveLength(2)
  expect(two?.reservedHeight).toBe(true)

  // 5 arriving models: capped to 4 rows (3 models + "2 more"), then folds from its heading.
  const five = build(makeEntry(makeModels(5)))
  expect(five?.rows).toHaveLength(PENDING_GROUP_ROWS)
  expect(five?.rows.at(-1)?.key).toBe('more:claude')
  expect(five?.rows.at(-1)?.label).toContain('2')
  five?.rows.at(-1)?.onSelect(false)
  expect(toggledFirst).toBe(agentPickerModelRowKey('claude', 'model-4'))

  const fiveExpanded = build(makeEntry(makeModels(5)), { expanded: new Set(['claude']) })
  expect(fiveExpanded?.rows).toHaveLength(5)
  toggledGroup = undefined
  fiveExpanded?.onFold?.()
  expect(toggledGroup).toBe('claude')

  // 7 arriving models with a kept model outside the top 3: keeps the pinned row visible in 4 rows.
  const seven = build(makeEntry(makeModels(7)), { keptModel: 'model-6' })
  expect(seven?.rows).toHaveLength(PENDING_GROUP_ROWS)
  const pinnedKey = agentPickerModelRowKey('claude', 'model-6')
  expect(seven?.rows.some((row) => row.key === pinnedKey)).toBe(true)
  expect(seven?.rows.at(-1)?.label).toContain('4')
  seven?.rows.at(-1)?.onSelect(false)
  expect(toggledFirst).toBe(agentPickerModelRowKey('claude', 'model-3'))

  // Default row + 4 models without isDefault: 1 default + 2 models + "2 more" = 4 rows.
  const noDefaultModels = makeModels(4).map((model) => ({ ...model, isDefault: false }))
  const withDefault = build(makeEntry(noDefaultModels), {
    keptModel: 'model-1',
    startModels: new Map<TuiAgent, string | undefined>()
  })
  expect(withDefault?.rows).toHaveLength(PENDING_GROUP_ROWS)
  expect(withDefault?.rows[0]?.key).toBe(agentPickerModelRowKey('claude'))
  expect(withDefault?.rows.at(-1)?.key).toBe('more:claude')
})

it('shows no unavailable or loading model note for flag-only Freehand launch setup', () => {
  const freehand: AgentPickerEntry = {
    ...makeEntry([]),
    agent: 'freehand',
    label: 'Freehand',
    surfaces: ['terminal'],
    defaultSurface: 'terminal',
    catalog: { origin: 'unknown' },
    catalogRead: undefined
  }
  expect(agentLaunchSetupCatalogState(freehand, [], undefined, 'terminal')).toEqual({
    hasModels: false,
    catalogPending: false,
    catalogMessage: null,
    catalogRetryable: false
  })
  expect(
    agentLaunchSetupCatalogState(freehand, [], 'foo/bar', 'terminal').catalogMessage
  ).toBeNull()

  // Other agents with an unknown listing still surface their catalog message; listed agents stay clean.
  const unknownOther: AgentPickerEntry = { ...makeEntry([]), catalogRead: undefined }
  expect(
    agentLaunchSetupCatalogState(unknownOther, [], undefined, 'terminal').catalogMessage
  ).not.toBeNull()
  expect(
    agentLaunchSetupCatalogState(
      makeEntry(makeModels(1)),
      [{ id: 'model-1' }],
      undefined,
      'terminal'
    )
  ).toEqual({
    hasModels: true,
    catalogPending: false,
    catalogMessage: null,
    catalogRetryable: false
  })

  expect(agentPickerModelIsFlagOnly('freehand')).toBe(true)
  for (const agent of ['claude', 'codex', 'grok', 'zcode', 'minimax-code', 'muse'] as const) {
    expect(agentPickerModelIsFlagOnly(agent)).toBe(false)
  }
})
