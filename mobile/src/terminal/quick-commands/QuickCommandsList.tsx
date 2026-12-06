import { Plus } from 'lucide-react-native'
import { MobileAgentIcon } from '../../components/icons/MobileAgentIcon'
import { MOBILE_AGENT_CATALOG } from '../../agents/mobile-agent-catalog'
import type { TerminalQuickCommand } from '../../../../src/shared/terminal/quick-commands/terminal-quick-command-types'
import type { TuiAgent } from '../../../../src/shared/agent-launch/catalog/tui-agent'
import { supportsTerminalAgentQuickCommand } from '../../../../src/shared/terminal/quick-commands/terminal-quick-commands'
import { ListRow } from '../../ui/components/ListRow'
import { ListSection } from '../../ui/components/ListSection'
import { Spinner } from '../../ui/components/Progress'
import { SearchField } from '../../ui/components/SearchField'
import { Text } from '../../ui/components/Text'
import { View } from '../../ui/primitives'
import { QuickCommandRow } from './QuickCommandRow'
import { useMobileTranslation } from '../../i18n/use-mobile-translation'

export const QUICK_COMMAND_SUPPORTED_AGENTS = MOBILE_AGENT_CATALOG.filter((entry) =>
  supportsTerminalAgentQuickCommand(entry.id)
)

export const QUICK_COMMAND_SEARCH_QUERY_MAX_LENGTH = 2048

type ListProps = {
  repoCommands: TerminalQuickCommand[]
  globalCommands: TerminalQuickCommand[]
  totalCount: number
  query: string
  loading: boolean
  disabled: boolean
  error: string | null
  onQueryChange: (value: string) => void
  onLaunch: (command: TerminalQuickCommand) => void
  onEdit: (command: TerminalQuickCommand) => void
  onDelete: (command: TerminalQuickCommand) => void
  onAdd: () => void
}

export function QuickCommandsList({
  repoCommands,
  globalCommands,
  totalCount,
  query,
  loading,
  disabled,
  error,
  onQueryChange,
  onLaunch,
  onEdit,
  onDelete,
  onAdd
}: ListProps) {
  const t = useMobileTranslation()
  const hasVisible = repoCommands.length + globalCommands.length > 0
  // Why: keep an active filter clearable if a delete or paired desktop edit
  // leaves only one command while the sheet is open.
  const showSearch = totalCount > 1 || query.length > 0
  return (
    <View className="pb-2">
      {showSearch ? (
        <View className="px-4 py-2">
          <SearchField
            value={query}
            // Why: bound pasted text before it reaches the per-keystroke JS
            // search path; useful queries are far smaller than this budget.
            onChangeText={(value) =>
              onQueryChange(value.slice(0, QUICK_COMMAND_SEARCH_QUERY_MAX_LENGTH))
            }
            placeholder={t(
              'session.quickCommandsList.searchPlaceholder',
              'Search quick commands...'
            )}
            clearAccessibilityLabel={t('components.searchField.clearSearch', 'Clear search')}
          />
        </View>
      ) : null}

      {error ? (
        <Text variant="footnote" tone="danger" className="px-4 py-2">
          {error}
        </Text>
      ) : null}

      {loading && !hasVisible ? (
        <View className="items-center py-4">
          <Spinner />
        </View>
      ) : null}

      {!loading && totalCount === 0 ? (
        <Text variant="subhead" tone="muted" className="py-4 text-center">
          {t('session.quickCommandsList.emptyState', 'No quick commands yet.')}
        </Text>
      ) : null}

      {!loading && totalCount > 0 && !hasVisible ? (
        <Text variant="subhead" tone="muted" className="py-4 text-center">
          {t('session.quickCommandsList.noMatches', 'No matching quick commands.')}
        </Text>
      ) : null}

      {repoCommands.length > 0 ? (
        <QuickCommandGroup
          label={t('session.quickCommandsList.projectGroup', 'This project')}
          first
          commands={repoCommands}
          onLaunch={onLaunch}
          onEdit={onEdit}
          onDelete={onDelete}
          disabled={disabled}
        />
      ) : null}

      {globalCommands.length > 0 ? (
        <QuickCommandGroup
          label={t('session.quickCommandsList.globalGroup', 'Global')}
          first={repoCommands.length === 0}
          commands={globalCommands}
          onLaunch={onLaunch}
          onEdit={onEdit}
          onDelete={onDelete}
          disabled={disabled}
        />
      ) : null}

      <ListSection variant="plain" className="pt-2">
        <ListRow
          title={t('session.quickCommandsList.newCommand', 'New quick command')}
          tone="action"
          leading={{ kind: 'icon', icon: Plus }}
          disabled={disabled}
          onPress={onAdd}
        />
      </ListSection>
    </View>
  )
}

function QuickCommandGroup({
  label,
  first,
  commands,
  onLaunch,
  onEdit,
  onDelete,
  disabled
}: {
  label: string
  first: boolean
  commands: TerminalQuickCommand[]
  onLaunch: (command: TerminalQuickCommand) => void
  onEdit: (command: TerminalQuickCommand) => void
  onDelete: (command: TerminalQuickCommand) => void
  disabled: boolean
}) {
  return (
    <ListSection variant="plain" header={label} first={first}>
      {commands.map((command) => (
        <QuickCommandRow
          key={command.id}
          command={command}
          onLaunch={onLaunch}
          onEdit={onEdit}
          onDelete={onDelete}
          disabled={disabled}
        />
      ))}
    </ListSection>
  )
}

export function QuickCommandAgentPicker({
  selected,
  onSelect
}: {
  selected: TuiAgent | null
  onSelect: (agent: TuiAgent) => void
}) {
  return (
    <ListSection variant="plain" className="pt-2">
      {QUICK_COMMAND_SUPPORTED_AGENTS.map((agent) => (
        <ListRow
          key={agent.id}
          title={agent.label}
          leading={{
            kind: 'custom',
            node: <MobileAgentIcon agentId={agent.id} size={20} />,
            width: 24
          }}
          selected={selected === agent.id}
          onPress={() => onSelect(agent.id)}
        />
      ))}
    </ListSection>
  )
}
