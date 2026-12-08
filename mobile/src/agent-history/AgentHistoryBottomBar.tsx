import { useMemo, useState } from 'react'
import { SlidersHorizontal } from 'lucide-react-native'
import { BottomSearchBar } from '../components/nav-bar/BottomSearchBar'
import { SheetHeader } from '../components/nav-bar/SheetHeader'
import { MobileAgentIcon } from '../components/icons/MobileAgentIcon'
import { useMobileTranslation } from '../i18n/use-mobile-translation'
import { triggerSelection } from '../platform/haptics/haptics'
import { ListRow } from '../ui/components/ListRow'
import { ListSection } from '../ui/components/ListSection'
import { Sheet } from '../ui/components/Sheet'
import {
  AI_VAULT_AGENTS,
  aiVaultAgentLabel,
  type AiVaultAgent,
  type AiVaultScope,
  type AiVaultSession,
  type AiVaultSort
} from '../../../src/shared/ai-vault/contracts/ai-vault-types'

// Desktop History's defaults: this workspace, every agent, most recently updated first.
export const AGENT_HISTORY_DEFAULT_SORT: AiVaultSort = 'updated'
const AGENT_HISTORY_DEFAULT_SCOPE: AiVaultScope = 'workspace'

export function agentHistoryShowsEveryAgent(agents: readonly AiVaultAgent[]): boolean {
  return AI_VAULT_AGENTS.every((agent) => agents.includes(agent))
}

type FilterProps = {
  sessions: readonly AiVaultSession[]
  scope: AiVaultScope
  agents: readonly AiVaultAgent[]
  sort: AiVaultSort
  onScopeChange: (scope: AiVaultScope) => void
  onAgentsChange: (agents: readonly AiVaultAgent[]) => void
  onSortChange: (sort: AiVaultSort) => void
}

/** How many settings differ from the defaults; the bottom bar's filter button shows it. */
function agentHistoryFilterCount({ scope, agents, sort }: FilterProps): number {
  return (
    (scope === AGENT_HISTORY_DEFAULT_SCOPE ? 0 : 1) +
    (agentHistoryShowsEveryAgent(agents) ? 0 : 1) +
    (sort === AGENT_HISTORY_DEFAULT_SORT ? 0 : 1)
  )
}

/** History's bar under the thumb, like the workspace list's: Filter & sort beside search. */
export function AgentHistoryBottomBar({
  query,
  onQueryChange,
  bottomInset,
  onCoveredHeightChange,
  ...filters
}: FilterProps & {
  query: string
  onQueryChange: (query: string) => void
  bottomInset: number
  onCoveredHeightChange: (height: number) => void
}) {
  const t = useMobileTranslation()
  const [showFilters, setShowFilters] = useState(false)
  const count = agentHistoryFilterCount(filters)
  // Kept: SearchField has no leading filter button with a count, nor a covered-height report.
  return (
    <>
      <BottomSearchBar
        value={query}
        onChangeText={onQueryChange}
        placeholder={t('agentHistory.panel.placeholder', 'Search')}
        bottomInset={bottomInset}
        leading={{
          icon: SlidersHorizontal,
          accessibilityLabel:
            count === 0
              ? t('agentHistory.filterSheet.title', 'Filter & sort')
              : t('agentHistory.filterSheet.activeLabel', 'Filter & sort, {{count}} active', {
                  count
                }),
          onPress: () => setShowFilters(true),
          badge: count
        }}
        onCoveredHeightChange={onCoveredHeightChange}
      />
      <AgentHistoryFilterSheet
        visible={showFilters}
        onClose={() => setShowFilters(false)}
        {...filters}
      />
    </>
  )
}

// Tasks' Filter & display sheet: rows apply as they're tapped, Done closes.
function AgentHistoryFilterSheet({
  visible,
  onClose,
  ...filters
}: FilterProps & { visible: boolean; onClose: () => void }) {
  const { sessions, scope, agents, sort, onScopeChange, onAgentsChange, onSortChange } = filters
  const t = useMobileTranslation()
  // Only agents with history here: desktop's full list is two dozen rows, most of them empty.
  const listedAgents = useMemo(() => {
    const present = new Set<AiVaultAgent>(sessions.map((session) => session.agent))
    return AI_VAULT_AGENTS.filter((agent) => present.has(agent) || !agents.includes(agent))
  }, [sessions, agents])
  const scopeOptions: { value: AiVaultScope; label: string }[] = [
    { value: 'workspace', label: t('agentHistory.panel.workspace', 'Workspace') },
    { value: 'project', label: t('agentHistory.panel.project', 'Project') },
    { value: 'all', label: t('agentHistory.panel.all', 'All') }
  ]
  const sortOptions: { value: AiVaultSort; label: string }[] = [
    { value: 'updated', label: t('agentHistory.viewControls.lastUpdated', 'Last updated') },
    { value: 'created', label: t('agentHistory.viewControls.created', 'Created') }
  ]
  // Picking a new option ticks; re-tapping the picked one doesn't.
  const pick = (selected: boolean, apply: () => void) => () => {
    if (!selected) {
      triggerSelection()
    }
    apply()
  }
  return (
    <Sheet
      visible={visible}
      onClose={onClose}
      detent="large"
      header={
        // Kept: ui SheetHeader's leading slot draws no disabled state for Reset.
        <SheetHeader
          title={t('agentHistory.filterSheet.title', 'Filter & sort')}
          leading={{
            label: t('agentHistory.filterSheet.reset', 'Reset'),
            onPress: () => {
              onScopeChange(AGENT_HISTORY_DEFAULT_SCOPE)
              onAgentsChange(AI_VAULT_AGENTS)
              onSortChange(AGENT_HISTORY_DEFAULT_SORT)
            },
            disabled: agentHistoryFilterCount(filters) === 0
          }}
          trailing={{ label: t('agentHistory.filterSheet.done', 'Done'), onPress: onClose }}
        />
      }
    >
      <ListSection
        variant="plain"
        header={t('agentHistory.filterSheet.scope', 'Sessions from')}
        first
      >
        {scopeOptions.map((option) => (
          <ListRow
            key={option.value}
            title={option.label}
            role="radio"
            selected={option.value === scope}
            onPress={pick(option.value === scope, () => onScopeChange(option.value))}
          />
        ))}
      </ListSection>
      <ListSection variant="plain" header={t('agentHistory.filterSheet.sortBy', 'Sort by')}>
        {sortOptions.map((option) => (
          <ListRow
            key={option.value}
            title={option.label}
            role="radio"
            selected={option.value === sort}
            onPress={pick(option.value === sort, () => onSortChange(option.value))}
          />
        ))}
      </ListSection>
      <ListSection variant="plain" header={t('agentHistory.viewControls.agents', 'Agents')}>
        <ListRow
          key="all"
          title={t('agentHistory.viewControls.allAgents', 'All agents')}
          role="checkbox"
          selected={agentHistoryShowsEveryAgent(agents)}
          onPress={pick(agentHistoryShowsEveryAgent(agents), () => onAgentsChange(AI_VAULT_AGENTS))}
        />
        {listedAgents.map((agent) => (
          <ListRow
            key={agent}
            title={aiVaultAgentLabel(agent)}
            leading={{
              kind: 'custom',
              node: <MobileAgentIcon agentId={agent} size={20} />,
              width: 24
            }}
            role="checkbox"
            selected={agents.includes(agent)}
            onPress={pick(agents.includes(agent), () =>
              onAgentsChange(
                agents.includes(agent)
                  ? agents.filter((candidate) => candidate !== agent)
                  : [...agents, agent]
              )
            )}
          />
        ))}
      </ListSection>
    </Sheet>
  )
}
