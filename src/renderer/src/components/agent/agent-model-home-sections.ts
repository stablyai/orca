import type { Translate } from '@/i18n/use-translate'
import {
  PENDING_GROUP_ROWS,
  type AgentModelPickerRow as Row,
  type AgentModelPickerSectionContent as Section
} from './AgentModelPickerSection'
import { pickerModelName, rowDetail } from './agent-launch-model-label'
import { agentStartBlocked, agentUnavailableLabel } from './agent-model-start-detail'
import { AGENT_SETTINGS_CHOICE, type AgentPickerChoice } from './agent-picker-search-rows'
import { savedModelLabel } from '#shared/agent-session/options/model-catalog/model-id-label'
import type { TuiAgent } from '#shared/agent-launch/catalog/tui-agent'
import type {
  AgentPickerEntry,
  AgentPickerModel
} from '#shared/agent-launch/picker/agent-launch-picker'
import {
  agentPickerGroupModels,
  agentPickerListsModels,
  agentPickerModelRowKey
} from '#shared/agent-launch/picker/agent-launch-picker-groups'

/** A choice of model, or of the agent's own default without one. */
type AgentModelPick = (entry: AgentPickerEntry, model?: string) => void
export type AgentModelIdentity = { agent: TuiAgent; model?: string }

const BOTS = 'bots'

/** Caps a collapsed group's top models to fit a reserved slot without copying the hidden tail. */
function capPendingGroupTop(
  baseTop: readonly AgentPickerModel[],
  baseMore: readonly AgentPickerModel[],
  budget: number,
  pinnedIds: readonly (string | undefined)[]
): { top: AgentPickerModel[]; hiddenCount: number; firstHidden: string | undefined } {
  const pinned = new Set(pinnedIds.filter((id): id is string => id !== undefined))
  const pinnedCount = baseTop.filter((model) => pinned.has(model.id)).length
  let unpinnedBudget = Math.max(0, budget - pinnedCount)
  const top: AgentPickerModel[] = []
  let demotedCount = 0
  let firstDemoted: string | undefined
  for (const model of baseTop) {
    if (top.length < budget && (pinned.has(model.id) || unpinnedBudget > 0)) {
      if (!pinned.has(model.id)) {
        unpinnedBudget--
      }
      top.push(model)
    } else {
      firstDemoted ??= model.id
      demotedCount++
    }
  }
  return {
    top,
    hiddenCount: baseMore.length + demotedCount,
    firstHidden: firstDemoted ?? baseMore[0]?.id
  }
}

/** The unsearched list: bots, one group per agent that lists models, then every other agent. */
export function agentModelHomeSections({
  entries,
  grouped,
  pendingGroups,
  current,
  kept,
  startModels,
  expanded,
  choices,
  blankTerminal,
  agentRow,
  choiceRow,
  onToggle,
  onPick,
  t
}: {
  entries: readonly AgentPickerEntry[]
  /** The agents with a group of their own, fixed while the menu is open. */
  grouped: ReadonlySet<TuiAgent>
  /** Groups that started pending in this opening keep their reserved height until expanded. */
  pendingGroups?: ReadonlySet<TuiAgent>
  current: AgentModelIdentity | undefined
  /** A row that stays listed where it was, though another is picked since. */
  kept: AgentModelIdentity | undefined
  /** The model each agent starts with while nothing is picked, where that is known. */
  startModels: ReadonlyMap<TuiAgent, string | undefined>
  expanded: ReadonlySet<string>
  choices: readonly AgentPickerChoice[]
  blankTerminal: AgentPickerChoice | undefined
  agentRow: (entry: AgentPickerEntry) => Row
  choiceRow: (choice: AgentPickerChoice) => Row
  onToggle: (group: string, firstNew?: string) => void
  onPick: AgentModelPick
  t: Translate
}): Section[] {
  const isCurrent = (agent: TuiAgent, model?: string): boolean =>
    current?.agent === agent && current.model === model
  const isIn = (entry: AgentPickerEntry): boolean => current?.agent === entry.agent
  const modelRows = (entry: AgentPickerEntry, models: readonly AgentPickerModel[]): Row[] => {
    const named = models.map((model) => ({ model, ...pickerModelName(entry, model) }))
    const seen = new Map<string, number>()
    const nameKey = (name: string, provider?: string): string => JSON.stringify([name, provider])
    for (const { name, provider } of named) {
      seen.set(nameKey(name, provider), (seen.get(nameKey(name, provider)) ?? 0) + 1)
    }
    return named.map(({ model, name, provider }) => {
      // Two rows the label and detail leave alike still need their model id.
      const duplicate = (seen.get(nameKey(name, provider)) ?? 0) > 1 ? model.id : undefined
      return {
        ...agentRow(entry),
        key: agentPickerModelRowKey(entry.agent, model.id),
        label: name,
        detail: rowDetail(provider, duplicate),
        legacy: model.isLegacy,
        current: isCurrent(entry.agent, model.id),
        setup: { entry, patch: { model: model.id } },
        onSelect: () => onPick(entry, model.id)
      }
    })
  }
  const defaultRow = (entry: AgentPickerEntry): Row => ({
    ...agentRow(entry),
    label: t('agentPicker.useAgentDefault', '{{agent}} default', { agent: entry.label }),
    // Its group's heading says why the agent can't start.
    detail: undefined,
    current: isCurrent(entry.agent),
    setup: { entry, patch: null },
    onSelect: () => onPick(entry)
  })
  /** `inLine`: under the agent's own row, which already has the agent's key. */
  const listedRows = (entry: AgentPickerEntry, inLine = false, maxRows?: number): Row[] => {
    const keptModel = kept?.agent === entry.agent ? kept.model : undefined
    const { top: baseTop, more: baseMore } = agentPickerGroupModels(entry, keptModel)
    const open = expanded.has(entry.agent)
    const known = [...baseTop, ...baseMore]
    // The agent's own pick, where neither its list nor a saved pick says which model that is.
    const offersDefault =
      startModels.get(entry.agent) === undefined &&
      (inLine ||
        !known.some((model) => model.isDefault) ||
        (kept?.agent === entry.agent && !kept.model))
    // Saved picks the list lacks; one that was picked on opening keeps its row, so nothing moves up.
    const unlisted = [...new Set([keptModel, isIn(entry) ? current?.model : undefined])].filter(
      (id): id is string => id !== undefined && !known.some((model) => model.id === id)
    )
    const prefix: Row[] = [
      ...(known.length && (offersDefault || isCurrent(entry.agent))
        ? [{ ...defaultRow(entry), ...(inLine ? { key: `default:${entry.agent}` } : {}) }]
        : []),
      ...unlisted.map((model): Row => ({
        ...agentRow(entry),
        key: agentPickerModelRowKey(entry.agent, model),
        label: savedModelLabel(entry.agent, model),
        detail: undefined,
        current: isCurrent(entry.agent, model),
        setup: { entry, patch: { model } },
        onSelect: () => onPick(entry, model)
      }))
    ]
    const capped =
      maxRows !== undefined && prefix.length + baseTop.length + (baseMore.length ? 1 : 0) > maxRows
    // A group that started pending keeps its reserved row count until the user expands it.
    const { top, hiddenCount, firstHidden } =
      capped && !open
        ? capPendingGroupTop(baseTop, baseMore, Math.max(0, maxRows - prefix.length - 1), [
            keptModel,
            isIn(entry) ? current?.model : undefined
          ])
        : { top: baseTop, hiddenCount: baseMore.length, firstHidden: baseMore[0]?.id }
    return [
      ...prefix,
      ...modelRows(entry, open ? known : top),
      ...(hiddenCount || (open && capped)
        ? [
            {
              key: `more:${entry.agent}`,
              label: open
                ? t('agentPicker.fewerModels', 'Fewer models')
                : t('agentPicker.countMore', '{{count}} more', { count: hiddenCount }),
              toggles: open ? ('open' as const) : ('closed' as const),
              onSelect: () =>
                onToggle(
                  entry.agent,
                  open ? undefined : agentPickerModelRowKey(entry.agent, firstHidden)
                )
            }
          ]
        : [])
    ]
  }
  const group = (entry: AgentPickerEntry): Section => {
    const reserved = pendingGroups?.has(entry.agent) === true
    const rows = listedRows(entry, false, reserved ? PENDING_GROUP_ROWS : undefined)
    // Its heading folds it, which stays in view however long the list.
    const fold = rows.at(-1)?.toggles === 'open' ? rows.pop() : undefined
    const loading = !agentPickerListsModels(entry) && entry.catalogRead === 'pending'
    return {
      key: entry.agent,
      // A host can keep an agent's list after its sign-in ran out.
      title: rowDetail(
        entry.label,
        rows.length ? agentUnavailableLabel(entry.catalog.unavailable, t) : undefined
      ),
      rows: rows.length || loading ? rows : [agentRow(entry)],
      loading,
      reservedHeight: reserved || loading,
      onFold: fold && (() => fold.onSelect(false)),
      jumps: [{ key: entry.agent, label: entry.label, icon: entry.agent }]
    }
  }
  /** One row for good: models that load later open under it instead of moving the rows below. */
  const line = (entry: AgentPickerEntry): Row[] => {
    if (!agentPickerListsModels(entry) || agentStartBlocked(entry)) {
      return [agentRow(entry)]
    }
    const key = `line:${entry.agent}`
    const open = expanded.has(key)
    const listed = open || isIn(entry) ? listedRows(entry, true) : []
    const picked = listed.find((row) => row.current)
    const opened = (picked ?? listed[0])?.key
    const row = agentRow(entry)
    return [
      {
        // The same key as before its models came, so the highlight and check stay on it.
        ...row,
        // Its card sets the picked model, which only this names while folded.
        detail: open ? row.detail : (picked?.label ?? row.detail),
        disabled: false,
        current: !open && isIn(entry),
        toggles: open ? 'open' : 'closed',
        opened,
        onSelect: () => onToggle(key, open ? row.key : (opened ?? listedRows(entry, true)[0]?.key))
      },
      ...(open ? listed : [])
    ]
  }
  const contacts = choices.filter((choice) => choice.id !== AGENT_SETTINGS_CHOICE)
  const contactsShown = contacts.filter((choice) => expanded.has(BOTS) || !choice.searchOnly)
  const hidden = contacts.length - contactsShown.length
  const botsTitle = t('agentPicker.bots', 'Bots')
  const ungrouped = entries.filter((entry) => !grouped.has(entry.agent))
  return [
    {
      key: BOTS,
      title: botsTitle,
      onFold:
        expanded.has(BOTS) && contacts.some((choice) => choice.searchOnly)
          ? () => onToggle(BOTS)
          : undefined,
      jumps: [{ key: BOTS, label: botsTitle, icon: contacts.slice(0, 2) }],
      rows: [
        ...contactsShown.map(choiceRow),
        ...(hidden
          ? [
              {
                key: 'more:bots',
                label: t('agentPicker.countMore', '{{count}} more', { count: hidden }),
                toggles: 'closed' as const,
                onSelect: () => onToggle(BOTS, contacts.find((choice) => choice.searchOnly)?.id)
              }
            ]
          : [])
      ]
    },
    ...entries.filter((entry) => grouped.has(entry.agent)).map(group),
    {
      key: 'others',
      title: grouped.size
        ? t('agentPicker.otherAgents', 'Other agents')
        : t('agentPicker.agents', 'Agents'),
      rows: ungrouped.flatMap(line),
      jumps: ungrouped.map(({ agent, label }) => ({
        key: agentPickerModelRowKey(agent),
        label,
        icon: agent,
        isRow: true
      }))
    },
    { key: 'blank', rows: blankTerminal ? [choiceRow(blankTerminal)] : [] }
  ].filter((section) => section.rows.length > 0 || ('loading' in section && section.loading))
}
