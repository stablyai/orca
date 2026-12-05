import type { TuiAgent } from '../../../../shared/agent-launch/catalog/tui-agent'
import { getAgentSessionOptionLaunchCatalog } from '../../../../shared/agent-session/options/agent-session-option-catalog'
import { useAppViewExternalStore } from '@/store/retained-views/app-state-view'
import { getAgentLabel } from '@/lib/agent-catalog/agent-catalog'
import { agentPickerListsCliModels } from './agent-launch-picker-cli-model-catalog'
import {
  agentPickerChoiceSeeds,
  type AgentPickerDefaultSettings
} from '../../../../shared/agent-launch/picker/agent-launch-picker-defaults'
import {
  agentPickerEntriesFromRows,
  filterUsableAgentPickerEntries,
  type AgentPickerEntry
} from '../../../../shared/agent-launch/picker/agent-launch-picker'
import { agentMenuRowReady } from '../../../../shared/agent-launch/picker/agent-launch-picker-rows'
import { isTuiAgentEnabled } from '../../../../shared/agent-launch/catalog/tui-agent-selection'
import type { NewTabAgentMenuModel } from './launch-menu/new-tab-agent-menu-model'

/**
 * Live picker entries for one (inventory key, open) generation. Catalog and seed reads land one
 * at a time for several seconds after the menu opens; holding them here instead of in the
 * owner's React state lets only the components that render entries re-render as they land.
 */
export type AgentPickerInventorySource = {
  getSnapshot: () => AgentPickerEntry[]
  subscribe: (listener: () => void) => () => void
}

type WritableAgentPickerInventorySource = AgentPickerInventorySource & {
  publish: (entries: readonly AgentPickerEntry[]) => void
}

export function createAgentPickerInventorySource(
  initial: AgentPickerEntry[]
): WritableAgentPickerInventorySource {
  let entries = initial
  const listeners = new Set<() => void>()
  return {
    getSnapshot: () => entries,
    subscribe: (listener) => {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
    publish: (next) => {
      // Why: a read that changed nothing (e.g. an unavailable catalog) must not re-render the menu.
      if (next.length === entries.length && next.every((entry, i) => entry === entries[i])) {
        return
      }
      entries = [...next]
      for (const listener of listeners) {
        listener()
      }
    }
  }
}

export function useAgentPickerInventoryEntries(
  source: AgentPickerInventorySource
): AgentPickerEntry[] {
  return useAppViewExternalStore(source.subscribe, source.getSnapshot, source.getSnapshot)
}

export type AgentPickerAcquisitionObserver = {
  publish: (entries: AgentPickerEntry[]) => void
  selected: () => TuiAgent | undefined
}
export type AgentPickerAcquisitionReads = {
  settings?: () => Promise<AgentPickerEntry[] | undefined>
  catalog: (
    entry: AgentPickerEntry,
    waitForListing: boolean,
    signal: AbortSignal,
    /** The host lists this agent's models again before answering. */
    relist?: boolean
  ) => Promise<AgentPickerEntry['catalog'] | undefined>
  refreshOnInvalidation?: (entry: AgentPickerEntry) => boolean
  subscribeInvalidation?: (listener: () => void) => () => void
  support: (entry: AgentPickerEntry) => Promise<AgentPickerEntry['structured'] | undefined>
}

export function observesAgentPickerHostCatalog(
  model: NewTabAgentMenuModel,
  usableOnly: boolean,
  disabledTuiAgents: Iterable<unknown> | null | undefined,
  refreshOnInvalidation: (row: { agent: TuiAgent }) => boolean
): boolean {
  return (
    model.state === 'settled' &&
    model.rows.some(
      (row) =>
        (!usableOnly ||
          (agentMenuRowReady(row) && isTuiAgentEnabled(row.agent, disabledTuiAgents))) &&
        refreshOnInvalidation(row)
    )
  )
}

export function buildAgentPickerInventoryEntries(args: {
  model: NewTabAgentMenuModel
  defaults: AgentPickerDefaultSettings | null | undefined
  usableOnly: boolean
  disabledTuiAgents: Iterable<unknown> | null | undefined
  coherentCatalog: boolean
  hasTarget: boolean
  hasCliDiscovery: boolean
  registeredAgents: readonly { agent: string }[] | undefined
}): AgentPickerEntry[] {
  const { model, defaults, usableOnly, disabledTuiAgents, coherentCatalog } = args
  if (model.state !== 'settled') {
    return []
  }
  const raw = agentPickerEntriesFromRows(
    model.rows,
    model.detection.detectedIds ?? [],
    (agent) => agentPickerChoiceSeeds(agent, defaults),
    getAgentLabel,
    model.defaultTuiAgent
  )
  const entries = usableOnly
    ? filterUsableAgentPickerEntries(raw, { disabled: disabledTuiAgents, label: getAgentLabel })
    : raw
  return entries.map((entry) => ({
    ...entry,
    coherentCatalog,
    ...((!args.hasTarget && !(args.hasCliDiscovery && agentPickerListsCliModels(entry))) ||
    !entry.surfaces.length ||
    (args.registeredAgents &&
      !args.registeredAgents.some(({ agent }) => agent === entry.agent) &&
      !getAgentSessionOptionLaunchCatalog(entry.agent))
      ? { catalogRead: 'unsupported' as const }
      : {})
  }))
}
