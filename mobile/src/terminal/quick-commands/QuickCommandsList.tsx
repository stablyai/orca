import { View, Text, Pressable, StyleSheet } from 'react-native'
import { Check, Plus, Search } from 'lucide-react-native'
import { radii, spacing } from '../../theme/mobile-theme'
import { themedStyleSheet, useThemedStyles } from '../../theme/themed-styles'
import { useMobileColors } from '../../theme/use-mobile-color-scheme'
import { MobileAgentIcon } from '../../components/icons/MobileAgentIcon'
import { composerInputStylesSheet } from '../../components/composer-input/composer-input-styles'
import { TextField } from '../../components/composer-input/TextField'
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
  const composerInputStyles = useThemedStyles(composerInputStylesSheet)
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
        <TextField
          leading={<Search size={16} color={colors.textMuted} />}
          style={composerInputStyles.filledField}
          value={query}
          onChangeText={onQueryChange}
          placeholder={t('session.quickCommandsList.searchPlaceholder', 'Search quick commands...')}
          autoCapitalize="none"
          autoCorrect={false}
          // Why: bound pasted text before it reaches the per-keystroke JS
          // search path; useful queries are far smaller than this budget.
          maxLength={QUICK_COMMAND_SEARCH_QUERY_MAX_LENGTH}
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

      <Pressable
        style={({ pressed }) => [
          styles.addRow,
          disabled && styles.disabled,
          pressed && !disabled && styles.pressed
        ]}
        disabled={disabled}
        onPress={onAdd}
        accessibilityRole="button"
      >
        <Plus size={18} color={colors.textSecondary} />
        <Text style={styles.addText}>
          {t('session.quickCommandsList.newCommand', 'New quick command')}
        </Text>
      </Pressable>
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
      <Text style={styles.groupLabel}>{label}</Text>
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
  const colors = useMobileColors()
  const styles = useThemedStyles(stylesSheet)
  return (
    <View style={styles.group} accessibilityRole="radiogroup">
      {QUICK_COMMAND_SUPPORTED_AGENTS.map((agent, index) => (
        <Pressable
          key={agent.id}
          style={({ pressed }) => [
            styles.row,
            index > 0 && styles.rowBorder,
            pressed && styles.pressed
          ]}
          onPress={() => onSelect(agent.id)}
          accessibilityRole="radio"
          accessibilityState={{ checked: selected === agent.id }}
          aria-checked={selected === agent.id}
        >
          <View style={styles.rowIcon}>
            <MobileAgentIcon agentId={agent.id} size={16} />
          </View>
          <Text style={styles.agentLabel}>{agent.label}</Text>
          {selected === agent.id ? <Check size={16} color={colors.textPrimary} /> : null}
        </Pressable>
      ))}
    </View>
  )
}

const stylesSheet = themedStyleSheet((colors) => ({
  pressed: { backgroundColor: colors.translucentFill },
  disabled: { opacity: 0.45 },
  listBody: { gap: spacing.sm, paddingBottom: spacing.sm },
  error: { color: colors.statusRed, fontSize: 13, paddingHorizontal: spacing.xs },
  loading: { paddingVertical: spacing.lg },
  empty: {
    color: colors.textMuted,
    fontSize: 14,
    textAlign: 'center',
    paddingVertical: spacing.lg
  },
  groupLabel: {
    fontSize: 11,
    fontWeight: '600',
    color: colors.textMuted,
    textTransform: 'uppercase',
    letterSpacing: 0.6,
    paddingHorizontal: spacing.xs,
    paddingTop: spacing.xs,
    paddingBottom: spacing.xs
  },
  group: { backgroundColor: colors.sheetGroup, borderRadius: radii.surface, overflow: 'hidden' },
  row: { flexDirection: 'row', alignItems: 'center' },
  rowBorder: { borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: colors.borderSubtle },
  rowIcon: {
    width: 26,
    height: 26,
    borderRadius: radii.tile,
    backgroundColor: colors.borderSubtle,
    alignItems: 'center',
    justifyContent: 'center'
  },
  agentLabel: { flex: 1, fontSize: 14, color: colors.textPrimary },
  addRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm,
    backgroundColor: colors.sheetGroup,
    borderRadius: radii.control,
    borderWidth: 1,
    borderStyle: 'dashed',
    borderColor: colors.borderSubtle,
    paddingVertical: spacing.md,
    paddingHorizontal: spacing.md,
    marginTop: spacing.xs
  },
  addText: { fontSize: 14, fontWeight: '600', color: colors.textPrimary }
}))
