import type { TuiAgent } from '#shared/agent-launch/catalog/tui-agent'
import { useAppViewExternalStore } from '@/store/retained-views/app-state-view'
import type { AgentPickerEntry } from '#shared/agent-launch/picker/agent-launch-picker'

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
  initial: AgentPickerEntry[],
  defaultSurfacePending = false
): WritableAgentPickerInventorySource {
  const project = (next: readonly AgentPickerEntry[]): AgentPickerEntry[] =>
    next.map((entry) =>
      entry.defaultSurfacePending === defaultSurfacePending
        ? entry
        : { ...entry, defaultSurfacePending }
    )
  let entries = project(initial)
  let published = initial
  const listeners = new Set<() => void>()
  return {
    getSnapshot: () => entries,
    subscribe: (listener) => {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
    publish: (next) => {
      // Why: a read that changed nothing (e.g. an unavailable catalog) must not re-render the menu.
      if (next.length === published.length && next.every((entry, i) => entry === published[i])) {
        return
      }
      published = [...next]
      entries = project(next)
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
    relist?: boolean,
    /** Model whose per-model efforts should be discovered on demand. */
    selectedModel?: string
  ) => Promise<AgentPickerEntry['catalog'] | undefined>
  /** The last settled answer, still good for this host and account. */
  saved?: (entry: AgentPickerEntry) => AgentPickerEntry['catalog'] | undefined
  refreshOnInvalidation?: (entry: AgentPickerEntry) => boolean
  subscribeInvalidation?: (listener: () => void) => () => void
  canDiscoverEfforts?: boolean
  support: (entry: AgentPickerEntry) => Promise<AgentPickerEntry['structured'] | undefined>
}
