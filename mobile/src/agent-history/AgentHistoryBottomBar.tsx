import { useMemo, useState } from 'react'
import { StyleSheet, View } from 'react-native'
import { BottomDrawer } from '../components/bottom-drawer/BottomDrawer'
import { ListGroup, ListRow, SectionHeader } from '../components/list/ListGroup'
import { ListFilter } from 'lucide-react-native'
import { BottomSearchBar } from '../components/nav-bar/BottomSearchBar'
import { SheetHeader } from '../components/nav-bar/SheetHeader'
import { MobileAgentIcon } from '../components/icons/MobileAgentIcon'
import { useMobileTranslation } from '../i18n/use-mobile-translation'
import { spacing } from '../theme/mobile-theme'
import {
  AI_VAULT_AGENTS,
  aiVaultAgentLabel,
  type AiVaultAgent,
  type AiVaultScope,
  type AiVaultSessionKind,
  type AiVaultSession,
  type AiVaultSort
} from '#shared/ai-vault/contracts/ai-vault-types'

// Desktop History's defaults: this workspace, every agent, most recently updated first.
export const AGENT_HISTORY_DEFAULT_SORT: AiVaultSort = 'updated'
const AGENT_HISTORY_DEFAULT_SCOPE: AiVaultScope = 'workspace'

export function agentHistoryShowsEveryAgent(
  agents: readonly AiVaultAgent[],
  availableAgents: readonly AiVaultAgent[] = AI_VAULT_AGENTS
): boolean {
  return availableAgents.every((agent) => agents.includes(agent))
}

type FilterProps = {
  sessions: readonly AiVaultSession[]
  scope: AiVaultScope
  agents: readonly AiVaultAgent[]
  sessionKind: AiVaultSessionKind
  onSessionKindChange: (kind: AiVaultSessionKind) => void
  sort: AiVaultSort
  onScopeChange: (scope: AiVaultScope) => void
  onAgentsChange: (agents: readonly AiVaultAgent[]) => void
  onSortChange: (sort: AiVaultSort) => void
}

function allSessionAgents(sessions: readonly AiVaultSession[]): AiVaultAgent[] {
  const seen = new Set<AiVaultAgent>(AI_VAULT_AGENTS)
  const all: AiVaultAgent[] = [...AI_VAULT_AGENTS]
  for (const session of sessions) {
    if (!seen.has(session.agent)) {
      seen.add(session.agent)
      all.push(session.agent)
    }
  }
  return all
}

/** How many settings differ from the defaults; the bottom bar's filter button shows it. */
function agentHistoryFilterCount({
  sessions,
  scope,
  agents,
  sort,
  sessionKind
}: FilterProps): number {
  return (
    (sessionKind === 'all' ? 0 : 1) +
    (scope === AGENT_HISTORY_DEFAULT_SCOPE ? 0 : 1) +
    (agentHistoryShowsEveryAgent(agents, allSessionAgents(sessions)) ? 0 : 1) +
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
  return (
    <>
      <BottomSearchBar
        value={query}
        onChangeText={onQueryChange}
        placeholder={t('agentHistory.panel.placeholder', 'Search')}
        bottomInset={bottomInset}
        leading={{
          icon: ListFilter,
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
  const allAgents = useMemo(() => allSessionAgents(sessions), [sessions])
  // Only agents with history here: desktop's full list is two dozen rows, most of them empty.
  const listedAgents = useMemo(() => {
    const present = new Set<AiVaultAgent>(sessions.map((session) => session.agent))
    return allAgents.filter((agent) => present.has(agent) || !agents.includes(agent))
  }, [allAgents, sessions, agents])
  const scopeOptions: { value: AiVaultScope; label: string }[] = [
    { value: 'workspace', label: t('agentHistory.panel.workspace', 'Workspace') },
    { value: 'project', label: t('agentHistory.panel.project', 'Project') },
    { value: 'all', label: t('agentHistory.panel.all', 'All') }
  ]
  const sessionKinds: { value: AiVaultSessionKind; label: string }[] = [
    { value: 'all', label: t('agentHistory.filterSheet.allSessions', 'All threads') },
    { value: 'main', label: t('agentHistory.filterSheet.mainSessions', 'Main threads only') },
    { value: 'subagents', label: t('agentHistory.filterSheet.subagents', 'Sub-agents only') }
  ]
  const sortOptions: { value: AiVaultSort; label: string }[] = [
    { value: 'updated', label: t('agentHistory.viewControls.lastUpdated', 'Last updated') },
    { value: 'created', label: t('agentHistory.viewControls.created', 'Created') }
  ]
  return (
    <BottomDrawer visible={visible} onClose={onClose}>
      <View style={styles.header}>
        <SheetHeader
          title={t('agentHistory.filterSheet.title', 'Filter & sort')}
          leading={{
            label: t('agentHistory.filterSheet.reset', 'Reset'),
            symbol: 'reset',
            onPress: () => {
              filters.onSessionKindChange('all')
              onScopeChange(AGENT_HISTORY_DEFAULT_SCOPE)
              onAgentsChange(allAgents)
              onSortChange(AGENT_HISTORY_DEFAULT_SORT)
            },
            disabled: agentHistoryFilterCount(filters) === 0
          }}
          trailing={{
            label: t('agentHistory.filterSheet.done', 'Done'),
            symbol: 'check',
            onPress: onClose
          }}
        />
      </View>
      <SectionHeader title={t('agentHistory.filterSheet.scope', 'Threads from')} first />
      <ListGroup>
        {scopeOptions.map((option) => (
          <ListRow
            key={option.value}
            title={option.label}
            selected={option.value === scope}
            onPress={() => onScopeChange(option.value)}
          />
        ))}
      </ListGroup>
      <SectionHeader title={t('agentHistory.filterSheet.sessionType', 'Thread type')} />
      <ListGroup>
        {sessionKinds.map((option) => (
          <ListRow
            key={option.value}
            title={option.label}
            selected={option.value === filters.sessionKind}
            onPress={() => filters.onSessionKindChange(option.value)}
          />
        ))}
      </ListGroup>
      <SectionHeader title={t('agentHistory.filterSheet.sortBy', 'Sort by')} />
      <ListGroup>
        {sortOptions.map((option) => (
          <ListRow
            key={option.value}
            title={option.label}
            selected={option.value === sort}
            onPress={() => onSortChange(option.value)}
          />
        ))}
      </ListGroup>
      <SectionHeader title={t('agentHistory.viewControls.agents', 'Agents')} />
      <ListGroup>
        <ListRow
          title={t('agentHistory.viewControls.allAgents', 'All agents')}
          selected={agentHistoryShowsEveryAgent(agents, allAgents)}
          accessibilityRole="checkbox"
          onPress={() => onAgentsChange(allAgents)}
        />
        {listedAgents.map((agent) => (
          <ListRow
            key={agent}
            title={aiVaultAgentLabel(agent)}
            leading={<MobileAgentIcon agentId={agent} size={17} />}
            selected={agents.includes(agent)}
            accessibilityRole="checkbox"
            onPress={() =>
              onAgentsChange(
                agents.includes(agent)
                  ? agents.filter((candidate) => candidate !== agent)
                  : [...agents, agent]
              )
            }
          />
        ))}
      </ListGroup>
    </BottomDrawer>
  )
}

const styles = StyleSheet.create({ header: { marginBottom: spacing.xs } })
