import type { Automation } from '../../../../../shared/automations/automation-definition'
import { useAppStore } from '@/store/index'
import { automationHostFilterStableKey } from '../../../../../shared/automations/ownership/automation-host-filter'
import type { AutomationHostCatalogEntry } from '../hosts/automation-host-catalog-types'
import { foldDesktopHostFilter } from '../hosts/automation-host-filter-resolution'
import { automationListBotHost } from '../listing/automation-list-bot-host'
import {
  automationListRowKey,
  type AutomationListRow
} from '../listing/automation-list-row-identity'
import { automationListFilterShowing } from '../listing/automation-list-view'
import type { AutomationCreateDestination } from './automation-create-destination'
import type { AutomationSaveContext } from './automation-save-context'
import { showAutomationSavedToast } from './automation-orca-save-operations'

/** Keep an automation that is new on `host` from being saved out of sight of the list's filters. */
function showSavedAutomationInList(
  { local, list }: Pick<AutomationSaveContext, 'local' | 'list'>,
  automation: Automation,
  host: AutomationHostCatalogEntry,
  usageSummary: AutomationListRow['usageSummary']
): void {
  const { hostCatalog } = list
  // Read now: the save re-syncs saved preferences, so the scope the page rendered with may be old.
  const scopeKey = automationHostFilterStableKey(
    foldDesktopHostFilter(
      useAppStore.getState().automationHostFilter,
      hostCatalog.desktopAliasEnvironmentId
    )
  )
  if (scopeKey !== null && scopeKey !== host.stableKey) {
    hostCatalog.selectHost({ kind: 'all' })
  }
  local.setListSearchQuery('')
  local.setListFilter((filter) =>
    automationListFilterShowing(
      filter,
      {
        key: automationListRowKey(host.stableKey, automation.id),
        automation,
        catalogRef: host.stableRef,
        hostLabel: host.label,
        usageSummary
      },
      filter.bot
        ? automationListBotHost(filter.bot.hostId, hostCatalog.desktopAliasEnvironmentId)
        : null
    )
  )
}

/** `newHost` is the host a created or moved automation now lives on; null when it stayed put. */
export async function completeAutomationSave(
  context: AutomationSaveContext,
  automation: Automation,
  moveTarget: AutomationCreateDestination | null,
  originalRemoved: boolean,
  newHost: AutomationHostCatalogEntry | null
): Promise<void> {
  const { local, destination, pageRefresh } = context
  const {
    editingAutomationId,
    editingRowKey,
    setAutomations,
    setDraft,
    setSelectedAutomationRunPageId,
    setSelectedRowKey,
    selectAutomationId,
    setCreateOpen
  } = local
  const { invalidateRowHost } = destination
  if (editingAutomationId !== null) {
    invalidateRowHost(editingRowKey, 'definition')
  } else {
    await pageRefresh.hydratePersistedUIState()
  }
  setAutomations((current) => {
    const next = current.filter((entry) => entry.id !== automation.id)
    return [...next, automation].sort((left, right) => left.name.localeCompare(right.name))
  })
  setDraft((current) => ({ ...current, name: '', prompt: '' }))
  if (newHost) {
    // An update in place keeps its run history; a created or moved copy starts without one.
    const updatedRow =
      editingAutomationId !== null && !moveTarget
        ? context.list.visibleRows.find((row) => row.key === editingRowKey)
        : undefined
    showSavedAutomationInList(context, automation, newHost, updatedRow?.usageSummary ?? null)
  }
  await pageRefresh.refresh()
  if (editingAutomationId !== null && editingRowKey && !moveTarget) {
    setSelectedAutomationRunPageId(null)
    setSelectedRowKey(editingRowKey)
  }
  selectAutomationId(automation.id)
  setCreateOpen(false)
  if (editingAutomationId === null) {
    useAppStore.getState().recordFeatureInteraction('automation-created')
  }
  if (moveTarget && !originalRemoved) {
    return
  }
  showAutomationSavedToast(moveTarget, editingAutomationId)
}
