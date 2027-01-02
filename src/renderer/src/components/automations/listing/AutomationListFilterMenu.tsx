import React from 'react'
import { RailPageFilterButton } from '@/components/rail-page/RailPageToolbar'
import { RailPageFilterPill } from '@/components/rail-page/RailPageFilterPill'
import { Input } from '@/components/ui/input'
import { BotFilterMenuRow, useRemoveBotFilterLabel } from './AutomationListBotFilterRow'
import {
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
  DropdownMenuTrigger
} from '@/components/ui/dropdown-menu'
import { recomputeOn } from '@/lib/recompute-on'
import { AgentIcon } from '@/components/agent/icons/AgentIcon'
import { useTranslate } from '@/i18n/use-translate'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { useRuntimeStatusByEnvironmentId } from '@/store/slices/runtime-status/views/use-runtime-status-view'
import { useHostStructuredAgentsVersion } from '@/runtime/native-chat/agent-catalogs/use-host-structured-agent'
import {
  filterAutomationAgentOptions,
  formatAutomationAgentFilterValues
} from './automation-list-agent-filter'
import { useBoundedHostRows } from '@/components/host-picker/use-bounded-host-rows'
import { HostListSearchField } from '@/components/host-picker/HostListSearchField'
import { HostListOverflowNote } from '@/components/host-picker/HostListOverflowNote'
import type { AutomationHostCatalogEntry } from '../hosts/automation-host-catalog-types'
import {
  countAutomationListFilters,
  EMPTY_AUTOMATION_LIST_FILTER,
  type AutomationListFilter,
  type AutomationListLastRunFilter,
  type AutomationListStatusFilter
} from './automation-list-view'

const EMPTY_CUSTOM_AGENTS: readonly { id: string; name: string }[] = []

export function AutomationListFilterPills({
  filter,
  onChange,
  hostEntries,
  legacyHostScopeKey,
  hostLabel,
  onClearHost
}: {
  filter: AutomationListFilter
  onChange: (next: AutomationListFilter) => void
  hostEntries?: readonly AutomationHostCatalogEntry[]
  legacyHostScopeKey?: string | null
  /** Label of the selected host filter, when one is active and clearable here. */
  hostLabel?: string | null
  onClearHost?: () => void
}): React.JSX.Element | null {
  const t = useTranslate()
  const agentsVersion = useHostStructuredAgentsVersion()
  const runtimeStatuses = useRuntimeStatusByEnvironmentId()
  const customAgents = useAppStoreKey('settings', (settings) => settings?.customAcpAgents)
  const removeBotFilterLabel = useRemoveBotFilterLabel()
  const statusLabel = t('auto.components.automations.AutomationsPage.tableStatus', 'Status')
  const lastRunLabel = t('auto.components.automations.AutomationListFilterMenu.lastRun', 'Last run')
  const statusValueLabel =
    filter.status === 'enabled'
      ? t('auto.components.automations.AutomationDetail.eaa02014f8', 'Enabled')
      : filter.status === 'paused'
        ? t('auto.components.automations.AutomationDetail.b09b2384fd', 'Paused')
        : null
  const lastRunValueLabel =
    filter.lastRun === 'failed'
      ? t('auto.components.automations.AutomationListFilterMenu.failed', 'Failed')
      : filter.lastRun === 'succeeded'
        ? t('auto.components.automations.AutomationListFilterMenu.succeeded', 'Succeeded')
        : filter.lastRun === 'never'
          ? t('auto.components.automations.AutomationListFilterMenu.neverRan', 'Never ran')
          : null
  const agentValueLabel = filter.agentIds.length
    ? recomputeOn([agentsVersion, customAgents], () =>
        formatAutomationAgentFilterValues(filter.agentIds, filter.hostStableKeys, hostEntries, {
          legacyHostScopeKey,
          runtimeStatuses
        })
      )
    : null
  const hostPillLabel = onClearHost ? (hostLabel ?? null) : null
  if (
    !filter.bot &&
    !statusValueLabel &&
    !lastRunValueLabel &&
    !agentValueLabel &&
    !hostPillLabel
  ) {
    return null
  }
  return (
    <>
      {filter.bot ? (
        <RailPageFilterPill
          label={t('auto.components.automations.AutomationListFilterMenu.bot', 'Bot')}
          value={filter.bot.name}
          onClear={() => onChange({ ...filter, bot: null })}
          removeLabel={removeBotFilterLabel(filter.bot.name)}
        />
      ) : null}
      {hostPillLabel && onClearHost ? (
        <RailPageFilterPill
          label={t('auto.components.automations.AutomationsPage.tableHost', 'Host')}
          value={hostPillLabel}
          onClear={onClearHost}
        />
      ) : null}
      {statusValueLabel ? (
        <RailPageFilterPill
          label={statusLabel}
          value={statusValueLabel}
          onClear={() => onChange({ ...filter, status: 'all' })}
        />
      ) : null}
      {lastRunValueLabel ? (
        <RailPageFilterPill
          label={lastRunLabel}
          value={lastRunValueLabel}
          onClear={() => onChange({ ...filter, lastRun: 'all' })}
        />
      ) : null}
      {agentValueLabel ? (
        <RailPageFilterPill
          label={t('auto.components.automations.AutomationListFilterMenu.agent', 'Agent')}
          value={agentValueLabel}
          onClear={() => onChange({ ...filter, agentIds: [] })}
        />
      ) : null}
    </>
  )
}

/** One row per catalog host, bounded and searchable; selected hosts always stay listed. */
function AutomationHostFilterRows({
  entries,
  selectedHostKeys,
  onToggle
}: {
  entries: readonly AutomationHostCatalogEntry[]
  selectedHostKeys: readonly string[]
  onToggle: (stableKey: string) => void
}): React.JSX.Element {
  const selected = new Set(selectedHostKeys)
  const rows = useBoundedHostRows(
    entries.map((entry) => ({
      id: entry.stableKey,
      label: entry.label
    })),
    selected
  )
  return (
    <>
      {rows.searchable ? (
        <HostListSearchField value={rows.query} onChange={rows.setQuery} inMenu />
      ) : null}
      {rows.shown.map((row) => (
        <DropdownMenuCheckboxItem
          key={row.id}
          checked={selected.has(row.id)}
          onCheckedChange={() => onToggle(row.id)}
          onSelect={(event) => event.preventDefault()}
        >
          {row.label}
        </DropdownMenuCheckboxItem>
      ))}
      <HostListOverflowNote hiddenCount={rows.hiddenCount} />
    </>
  )
}

export function AutomationListFilterMenu({
  filter,
  onChange,
  hostEntries,
  legacyHostScopeKey
}: {
  filter: AutomationListFilter
  onChange: (next: AutomationListFilter) => void
  /** Reuses the host catalog so this menu can never disagree with the row data. */
  hostEntries?: readonly AutomationHostCatalogEntry[]
  legacyHostScopeKey?: string | null
}): React.JSX.Element {
  const t = useTranslate()
  const agentsVersion = useHostStructuredAgentsVersion()
  const runtimeStatuses = useRuntimeStatusByEnvironmentId()
  const activeCount = countAutomationListFilters(filter)
  const selectedHostKeys = filter.hostStableKeys ?? []

  const toggleHost = (stableKey: string): void => {
    const nextHostKeys = selectedHostKeys.includes(stableKey)
      ? selectedHostKeys.filter((selectedKey) => selectedKey !== stableKey)
      : [...selectedHostKeys, stableKey]
    onChange({ ...filter, hostStableKeys: nextHostKeys })
  }
  const statusLabel = t('auto.components.automations.AutomationsPage.tableStatus', 'Status')
  const lastRunLabel = t('auto.components.automations.AutomationListFilterMenu.lastRun', 'Last run')
  const agentLabel = t('auto.components.automations.AutomationListFilterMenu.agent', 'Agent')
  const customAgents =
    useAppStoreKey('settings', (settings) => settings?.customAcpAgents) ?? EMPTY_CUSTOM_AGENTS
  const selectedAgentIds = filter.agentIds
  const [agentQuery, setAgentQuery] = React.useState('')
  const filteredAgents = recomputeOn([agentsVersion], () =>
    filterAutomationAgentOptions(customAgents, agentQuery, {
      selectedHostKeys,
      legacyHostScopeKey,
      hostEntries,
      selectedAgentIds,
      runtimeStatuses
    })
  )

  const toggleAgent = (agentId: (typeof filteredAgents)[number]['id']): void => {
    const nextAgentIds = selectedAgentIds.includes(agentId)
      ? selectedAgentIds.filter((selectedId) => selectedId !== agentId)
      : [...selectedAgentIds, agentId]
    onChange({ ...filter, agentIds: nextAgentIds })
  }

  return (
    <DropdownMenu onOpenChange={(open) => !open && setAgentQuery('')}>
      <DropdownMenuTrigger asChild>
        <RailPageFilterButton activeCount={activeCount} />
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start" className="w-48">
        {filter.bot ? (
          <>
            <BotFilterMenuRow
              name={filter.bot.name}
              onClear={() => onChange({ ...filter, bot: null })}
            />
            <DropdownMenuSeparator />
          </>
        ) : null}
        {hostEntries ? (
          <>
            <DropdownMenuSub>
              <DropdownMenuSubTrigger>
                {t('auto.components.automations.AutomationsPage.tableHost', 'Host')}
              </DropdownMenuSubTrigger>
              <DropdownMenuSubContent className="max-h-80 overflow-y-auto scrollbar-sleek">
                <DropdownMenuCheckboxItem
                  checked={selectedHostKeys.length === 0}
                  onCheckedChange={() => onChange({ ...filter, hostStableKeys: [] })}
                  onSelect={(event) => event.preventDefault()}
                >
                  {t('auto.components.automations.hostPicker.allHosts', 'All hosts')}
                </DropdownMenuCheckboxItem>
                <AutomationHostFilterRows
                  entries={hostEntries}
                  selectedHostKeys={selectedHostKeys}
                  onToggle={toggleHost}
                />
              </DropdownMenuSubContent>
            </DropdownMenuSub>
            <DropdownMenuSeparator />
          </>
        ) : null}
        <DropdownMenuSub>
          <DropdownMenuSubTrigger>{statusLabel}</DropdownMenuSubTrigger>
          <DropdownMenuSubContent>
            <DropdownMenuRadioGroup
              value={filter.status}
              onValueChange={(value) =>
                onChange({ ...filter, status: value as AutomationListStatusFilter })
              }
            >
              <DropdownMenuRadioItem value="all">
                {t('auto.components.automations.AutomationListFilterMenu.all', 'All')}
              </DropdownMenuRadioItem>
              <DropdownMenuRadioItem value="enabled">
                {t('auto.components.automations.AutomationDetail.eaa02014f8', 'Enabled')}
              </DropdownMenuRadioItem>
              <DropdownMenuRadioItem value="paused">
                {t('auto.components.automations.AutomationDetail.b09b2384fd', 'Paused')}
              </DropdownMenuRadioItem>
            </DropdownMenuRadioGroup>
          </DropdownMenuSubContent>
        </DropdownMenuSub>
        <DropdownMenuSeparator />
        <DropdownMenuSub>
          <DropdownMenuSubTrigger>{lastRunLabel}</DropdownMenuSubTrigger>
          <DropdownMenuSubContent>
            <DropdownMenuRadioGroup
              value={filter.lastRun}
              onValueChange={(value) =>
                onChange({ ...filter, lastRun: value as AutomationListLastRunFilter })
              }
            >
              <DropdownMenuRadioItem value="all">
                {t('auto.components.automations.AutomationListFilterMenu.all', 'All')}
              </DropdownMenuRadioItem>
              <DropdownMenuRadioItem value="failed">
                {t('auto.components.automations.AutomationListFilterMenu.failed', 'Failed')}
              </DropdownMenuRadioItem>
              <DropdownMenuRadioItem value="succeeded">
                {t('auto.components.automations.AutomationListFilterMenu.succeeded', 'Succeeded')}
              </DropdownMenuRadioItem>
              <DropdownMenuRadioItem value="never">
                {t('auto.components.automations.AutomationListFilterMenu.neverRan', 'Never ran')}
              </DropdownMenuRadioItem>
            </DropdownMenuRadioGroup>
          </DropdownMenuSubContent>
        </DropdownMenuSub>
        <DropdownMenuSeparator />
        <DropdownMenuSub onOpenChange={(open) => !open && setAgentQuery('')}>
          <DropdownMenuSubTrigger>{agentLabel}</DropdownMenuSubTrigger>
          <DropdownMenuSubContent className="max-h-80 overflow-y-auto scrollbar-sleek">
            <div className="p-1">
              <Input
                value={agentQuery}
                onChange={(event) => setAgentQuery(event.target.value)}
                onKeyDown={(event) => {
                  if (event.key !== 'Escape' && event.key !== 'Tab') {
                    event.stopPropagation()
                  }
                }}
                onPointerDown={(event) => event.stopPropagation()}
                placeholder={t(
                  'auto.components.automations.AutomationListFilterMenu.926e785e4d',
                  'Search agents...'
                )}
                aria-label={t(
                  'auto.components.automations.AutomationListFilterMenu.926e785e4d',
                  'Search agents...'
                )}
                className="h-7 px-2 text-xs"
              />
            </div>
            <DropdownMenuCheckboxItem
              checked={selectedAgentIds.length === 0}
              onCheckedChange={() => onChange({ ...filter, agentIds: [] })}
              onSelect={(event) => event.preventDefault()}
            >
              {t('auto.components.automations.AutomationListFilterMenu.all', 'All')}
            </DropdownMenuCheckboxItem>
            {filteredAgents.map((agent) => (
              <DropdownMenuCheckboxItem
                key={agent.id}
                checked={selectedAgentIds.includes(agent.id)}
                onCheckedChange={() => toggleAgent(agent.id)}
                onSelect={(event) => event.preventDefault()}
              >
                <span className="inline-flex size-3.5 shrink-0 items-center justify-center [&_img]:size-3.5 [&_svg]:size-3.5!">
                  <AgentIcon
                    agent={agent.agentId}
                    executionHostId={agent.executionHostId}
                    size={14}
                  />
                </span>
                <span className="max-w-56 truncate">{agent.label}</span>
              </DropdownMenuCheckboxItem>
            ))}
            {filteredAgents.length === 0 ? (
              <div className="px-2 py-1.5 text-xs text-muted-foreground">
                {t(
                  'auto.components.automations.AutomationListFilterMenu.491043ee45',
                  'No agents match your search.'
                )}
              </div>
            ) : null}
          </DropdownMenuSubContent>
        </DropdownMenuSub>
        {activeCount > 0 ? (
          <>
            <DropdownMenuSeparator />
            <DropdownMenuItem onSelect={() => onChange(EMPTY_AUTOMATION_LIST_FILTER)}>
              {t('auto.components.automations.AutomationListFilterMenu.clear', 'Clear filters')}
            </DropdownMenuItem>
          </>
        ) : null}
      </DropdownMenuContent>
    </DropdownMenu>
  )
}
