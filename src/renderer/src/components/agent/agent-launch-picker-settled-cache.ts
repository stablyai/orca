import type { AgentPickerEntry } from '../../../../shared/agent-launch/picker/agent-launch-picker'
import {
  updateAgentPickerCatalog,
  type AgentPickerCatalogJob,
  type AgentPickerSupportRead
} from './agent-picker-catalog-jobs'

const SETTLED_PICKER_INVENTORY_LIMIT = 32
type SettledSupport = { value: AgentPickerEntry['structured'] | undefined }
type SettledPickerInventory = {
  catalogs: Map<string, AgentPickerEntry['catalog']>
  supports: Map<string, SettledSupport>
}
// Why: closing the popover retires its acquisition. Keep the last settled catalog and launch
// support for that inventory so the next open shows usable controls while fresh reads run.
const settledPickerInventories = new Map<string, SettledPickerInventory>()

function settledPickerInventory(key: string, create: boolean): SettledPickerInventory | undefined {
  const existing = settledPickerInventories.get(key)
  if (existing) {
    settledPickerInventories.delete(key)
    settledPickerInventories.set(key, existing)
    return existing
  }
  if (!create) {
    return undefined
  }
  const inventory: SettledPickerInventory = { catalogs: new Map(), supports: new Map() }
  settledPickerInventories.set(key, inventory)
  if (settledPickerInventories.size > SETTLED_PICKER_INVENTORY_LIMIT) {
    const oldest = settledPickerInventories.keys().next().value
    if (oldest !== undefined) {
      settledPickerInventories.delete(oldest)
    }
  }
  return inventory
}

function rememberSettledCatalog(
  key: string,
  agent: string,
  catalog: AgentPickerEntry['catalog']
): void {
  const inventory = settledPickerInventory(key, true)
  if (!inventory) {
    return
  }
  inventory.catalogs.delete(agent)
  inventory.catalogs.set(agent, catalog)
}

/** Updates one catalog read and keeps its settled result for the next open. */
export function settlePickerCatalog(
  key: string,
  entries: AgentPickerEntry[],
  job: AgentPickerCatalogJob,
  catalog: AgentPickerEntry['catalog'],
  refresh: boolean
): AgentPickerEntry[] {
  const agent = entries[job.index].agent
  if (catalog.unavailable !== undefined) {
    settledPickerInventory(key, false)?.catalogs.delete(agent)
  } else if (!refresh && catalog.origin !== 'unknown') {
    rememberSettledCatalog(key, agent, catalog)
  }
  return updateAgentPickerCatalog(entries, job, {
    catalog,
    catalogRead: refresh ? 'pending' : 'settled'
  })
}

/** Records a settled support read and returns the settled state that publishes it. */
export function rememberSupportRead(
  key: string,
  agent: string,
  value: AgentPickerEntry['structured'] | undefined
): AgentPickerSupportRead {
  if (value === undefined) {
    settledPickerInventory(key, false)?.supports.delete(agent)
    return { state: 'settled', value }
  }
  const inventory = settledPickerInventory(key, true)
  if (inventory) {
    inventory.supports.delete(agent)
    inventory.supports.set(agent, { value })
  }
  return { state: 'settled', value, hasSettled: true }
}

/** The settled support read seeded as queued, so a reopen re-read keeps its result visible. */
export function seedSettledSupportRead(key: string, agent: string): AgentPickerSupportRead {
  const support = settledPickerInventory(key, false)?.supports.get(agent)
  return support
    ? {
        state: 'queued',
        hasSettled: true,
        ...(support.value !== undefined ? { value: support.value } : {})
      }
    : { state: 'queued' }
}

/** Seeds entries from the last settled answers, keeping controls usable while fresh reads run. */
export function seedSettledEntries(key: string, entries: AgentPickerEntry[]): AgentPickerEntry[] {
  const settled = settledPickerInventory(key, false)
  if (!settled) {
    return entries
  }
  let changed = false
  const seeded = entries.map((entry): AgentPickerEntry => {
    const catalog =
      entry.catalog.origin === 'unknown' && entry.catalogRead !== 'unsupported'
        ? settled.catalogs.get(entry.agent)
        : undefined
    const support = entry.structuredDefaultsPending ? settled.supports.get(entry.agent) : undefined
    if (!catalog && !support) {
      return entry
    }
    changed = true
    return {
      ...entry,
      ...(catalog ? { catalog } : {}),
      ...(support
        ? {
            structured: support.value || entry.structured,
            structuredDefaultsPending: !support.value && entry.structuredDefaultsPending !== false
          }
        : {})
    }
  })
  return changed ? seeded : entries
}
