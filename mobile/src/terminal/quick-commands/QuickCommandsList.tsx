import { View, Text } from 'react-native'
import { Plus } from 'lucide-react-native'
import { MobileSearchField } from '../../components/controls/MobileSearchField'
import {
  LIST_LEADING_INSET,
  ListGroup,
  ListRow,
  SectionHeader
} from '../../components/list/ListGroup'
import { radii, spacing } from '../../theme/mobile-theme'
import { themedStyleSheet, useThemedStyles } from '../../theme/themed-styles'
import { useMobileColors } from '../../theme/use-mobile-color-scheme'
import { MobileAgentIcon } from '../../components/icons/MobileAgentIcon'
import { MOBILE_AGENT_CATALOG } from '../../agents/mobile-agent-catalog'
import type { TerminalQuickCommand } from '#shared/terminal/quick-commands/terminal-quick-command-types'
import type { TuiAgent } from '#shared/agent-launch/catalog/tui-agent'
import { supportsTerminalAgentQuickCommand } from '#shared/terminal/quick-commands/terminal-quick-commands'
import { SheetSecondaryButton } from '../../components/sheets/SheetSecondaryButton'
import { QuickCommandRow } from './QuickCommandRow'
import { useMobileTranslation } from '../../i18n/use-mobile-translation'
import { WaitSpinner } from '../../components/feedback/WaitSpinner'

const QUICK_COMMAND_SUPPORTED_AGENTS = MOBILE_AGENT_CATALOG.filter((entry) =>
  supportsTerminalAgentQuickCommand(entry.id)
)

const QUICK_COMMAND_SEARCH_QUERY_MAX_LENGTH = 2048

type ListProps = {
  repoCommands: TerminalQuickCommand[]
  globalCommands: TerminalQuickCommand[]
  totalCount: number
  query: string
  loading: boolean
  disabled: boolean
  error: string | null
  /** Reads the list again after a failed load. */
  onRetry: (() => void) | null
  onQueryChange: (value: string) => void
  onLaunch: (command: TerminalQuickCommand) => void
  onEdit: (command: TerminalQuickCommand) => void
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
  onRetry,
  onQueryChange,
  onLaunch,
  onEdit,
  onAdd
}: ListProps) {
  const colors = useMobileColors()
  const styles = useThemedStyles(stylesSheet)
  const t = useMobileTranslation()
  const hasVisible = repoCommands.length + globalCommands.length > 0
  // Why: keep an active filter clearable if a delete or paired desktop edit
  // leaves only one command while the sheet is open.
  const showSearch = totalCount > 1 || query.length > 0
  return (
    <View style={styles.listBody}>
      {showSearch ? (
        <MobileSearchField
          value={query}
          // Bounded before it reaches the per-keystroke search.
          onChangeText={(text) =>
            onQueryChange(text.slice(0, QUICK_COMMAND_SEARCH_QUERY_MAX_LENGTH))
          }
          placeholder={t('session.quickCommandsList.searchPlaceholder', 'Search quick commands...')}
        />
      ) : null}

      {error ? <Text style={styles.error}>{error}</Text> : null}
      {onRetry ? (
        <SheetSecondaryButton label={t('common.retry', 'Retry')} onPress={onRetry} />
      ) : null}

      {loading && !hasVisible ? <WaitSpinner style={styles.loading} /> : null}

      {!loading && !onRetry && totalCount === 0 ? (
        <Text style={styles.empty}>
          {t('session.quickCommandsList.emptyState', 'No quick commands yet.')}
        </Text>
      ) : null}

      {!loading && totalCount > 0 && !hasVisible ? (
        <Text style={styles.empty}>
          {t('session.quickCommandsList.noMatches', 'No matching quick commands.')}
        </Text>
      ) : null}

      {repoCommands.length > 0 ? (
        <QuickCommandGroup
          label={t('session.quickCommandsList.projectGroup', 'This project')}
          commands={repoCommands}
          onLaunch={onLaunch}
          onEdit={onEdit}
          disabled={disabled}
        />
      ) : null}

      {globalCommands.length > 0 ? (
        <QuickCommandGroup
          label={t('session.quickCommandsList.globalGroup', 'Global')}
          commands={globalCommands}
          onLaunch={onLaunch}
          onEdit={onEdit}
          disabled={disabled}
        />
      ) : null}

      <ListGroup style={styles.addGroup}>
        <ListRow
          title={t('session.quickCommandsList.newCommand', 'New quick command')}
          leading={<Plus size={22} color={colors.textPrimary} strokeWidth={1.8} />}
          disabled={disabled}
          onPress={onAdd}
        />
      </ListGroup>
    </View>
  )
}

function QuickCommandGroup({
  label,
  commands,
  onLaunch,
  onEdit,
  disabled
}: {
  label: string
  commands: TerminalQuickCommand[]
  onLaunch: (command: TerminalQuickCommand) => void
  onEdit: (command: TerminalQuickCommand) => void
  disabled: boolean
}) {
  const styles = useThemedStyles(stylesSheet)
  return (
    <View>
      <SectionHeader title={label} first />
      <View style={styles.group}>
        {commands.map((command, index) => (
          <QuickCommandRow
            key={command.id}
            command={command}
            first={index === 0}
            onLaunch={onLaunch}
            onEdit={onEdit}
            disabled={disabled}
          />
        ))}
      </View>
    </View>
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
    <ListGroup separatorInset={LIST_LEADING_INSET}>
      {QUICK_COMMAND_SUPPORTED_AGENTS.map((agent) => (
        <ListRow
          key={agent.id}
          title={agent.label}
          leading={<MobileAgentIcon agentId={agent.id} size={20} />}
          selected={selected === agent.id}
          onPress={() => onSelect(agent.id)}
        />
      ))}
    </ListGroup>
  )
}

const stylesSheet = themedStyleSheet((colors) => ({
  listBody: { gap: spacing.sm, paddingBottom: spacing.sm },
  error: { color: colors.statusRed, fontSize: 13, paddingHorizontal: spacing.xs },
  loading: { paddingVertical: spacing.lg },
  empty: {
    color: colors.textMuted,
    fontSize: 15,
    textAlign: 'center',
    paddingVertical: spacing.lg
  },
  group: { backgroundColor: colors.sheetGroup, borderRadius: radii.group, overflow: 'hidden' },
  addGroup: { marginTop: spacing.md }
}))
