import { useRef } from 'react'
import { FileText, Globe, SquareTerminal, UserRound } from 'lucide-react-native'
import {
  ActionSheetContent,
  type ActionSheetAction
} from '../../components/sheets/ActionSheetModal'
import { BottomDrawer } from '../../components/bottom-drawer/BottomDrawer'
import { RisenSheetRows } from '../../components/bottom-drawer/second-tap-guard'
import {
  LIST_LEADING_INSET,
  ListGroup,
  ListRow,
  SectionHeader
} from '../../components/list/ListGroup'
import { MobileAgentIcon } from '../../components/icons/MobileAgentIcon'
import { SheetHeader } from '../../components/nav-bar/SheetHeader'
import { useMobileTranslation } from '../../i18n/use-mobile-translation'
import { spacing } from '../../theme/mobile-theme'
import { themedStyleSheet, useThemedStyles } from '../../theme/themed-styles'
import { useMobileColors } from '../../theme/use-mobile-color-scheme'
import type { MobileNewTabAgentOption } from '../agent-launch/mobile-new-tab-agent-options'
import type { NewTabAgentSurfaceChoice } from '../agent-launch/use-mobile-new-tab-agent-options'
import { MobileSegmentedControl } from '../../components/controls/MobileSegmentedControl'
import {
  WINDOWS_GIT_BASH_SHELL,
  type BuiltInWindowsTerminalShell
} from '../../../../src/shared/shell/launch/windows-terminal-shell'
import { WaitSpinner } from '../../components/feedback/WaitSpinner'

/** A bot's home: a new Home Chat, then a side chat with the bot on each agent, in place of the agents. */
export type MobileNewTabBotActions = {
  homeChat: ActionSheetAction
  sideChatsTitle: string
  sideChats: ActionSheetAction[]
}

type Props = {
  visible: boolean
  workspaceName: string
  agentOptions: readonly MobileNewTabAgentOption[]
  /** Chat or CLI for the agents below; null where the host can't take a pick. */
  surfaceChoice: NewTabAgentSurfaceChoice | null
  /** Loading, none, other-server or error; shown instead of the agent grid. */
  agentStatusRow: ActionSheetAction | null
  bot: MobileNewTabBotActions | null
  canCreateBrowser: boolean
  /** The profile a new browser tab opens in; null hides the row (one profile, or an older host). */
  browserProfileLabel: string | null
  canCreateMarkdownNote: boolean
  onClose: () => void
  onCreateAgent: (option: MobileNewTabAgentOption) => void
  /** Desktop's Windows shell entries the host would start, its default first; empty keeps one Terminal row. */
  terminalShells: readonly BuiltInWindowsTerminalShell[]
  onCreateTerminal: (shell?: BuiltInWindowsTerminalShell) => void
  /** Runs after the sheet has gone, so it may open another modal. */
  onCreateBrowser: () => void
  /** Runs after the sheet has gone, so it may open the picker. */
  onChooseBrowserProfile: () => void
  onCreateMarkdownNote: () => void
}

// Desktop's names for its Windows shell menu entries.
function windowsShellLabel(
  shell: BuiltInWindowsTerminalShell,
  t: ReturnType<typeof useMobileTranslation>
): string {
  switch (shell) {
    case 'powershell.exe':
      return t('session.sheets.shellPowerShell', 'PowerShell')
    case 'cmd.exe':
      return t('session.sheets.shellCmd', 'CMD Prompt')
    case WINDOWS_GIT_BASH_SHELL:
      return t('session.sheets.shellGitBash', 'Git Bash')
    case 'wsl.exe':
      return t('session.sheets.shellWsl', 'WSL')
  }
}

export function MobileNewTabSheet({
  visible,
  workspaceName,
  agentOptions,
  surfaceChoice,
  agentStatusRow,
  bot,
  canCreateBrowser,
  browserProfileLabel,
  canCreateMarkdownNote,
  onClose,
  onCreateAgent,
  terminalShells,
  onCreateTerminal,
  onCreateBrowser,
  onChooseBrowserProfile,
  onCreateMarkdownNote
}: Props) {
  const styles = useThemedStyles(stylesSheet)
  const colors = useMobileColors()
  const t = useMobileTranslation()
  // Wait for the iOS sheet window to unmount before presenting another native modal.
  const afterCloseRef = useRef<(() => void) | null>(null)
  const closeThen = (action: () => void) => {
    afterCloseRef.current = action
    onClose()
  }
  const closeAndRun = (action: () => void) => {
    onClose()
    action()
  }
  const showAgentRows = bot === null && agentStatusRow === null && agentOptions.length > 0
  const iconColor = colors.textSecondary
  return (
    <BottomDrawer
      visible={visible}
      onClose={onClose}
      onAfterClose={() => {
        const run = afterCloseRef.current
        afterCloseRef.current = null
        run?.()
      }}
      dragContentToDismiss
    >
      <SheetHeader
        title={t('session.sheets.newTab', 'New tab')}
        {...(workspaceName ? { subtitle: workspaceName } : {})}
      />
      <RisenSheetRows>
        {bot ? (
          <>
            {/* The Home Chat's confirm opens once this sheet has gone. */}
            <ActionSheetContent
              actions={[{ ...bot.homeChat, onPress: () => closeThen(bot.homeChat.onPress) }]}
            />
            <SectionHeader title={bot.sideChatsTitle} />
            <ActionSheetContent
              actions={bot.sideChats.map((action) => ({
                ...action,
                onPress: () => closeAndRun(action.onPress)
              }))}
            />
          </>
        ) : null}
        {showAgentRows && surfaceChoice ? (
          <MobileSegmentedControl
            segments={[
              { value: 'chat', label: t('session.sheets.chat', 'Chat') },
              { value: 'terminal', label: t('session.sheets.cli', 'CLI') }
            ]}
            selected={surfaceChoice.selected}
            onSelect={surfaceChoice.onSelect}
            fill
            onSheet
            testIDPrefix="new-tab-agent-surface-"
            style={styles.surfaceChoice}
          />
        ) : null}
        {bot ? <SectionHeader title={t('session.sheets.more', 'More')} /> : null}
        {/* One group: the agents, then the other kinds of tab. Rows that act carry no chevron. */}
        <ListGroup
          separatorInset={LIST_LEADING_INSET}
          style={
            bot ? undefined : showAgentRows && surfaceChoice ? styles.underChoice : styles.actions
          }
        >
          {bot === null && agentStatusRow ? (
            <ListRow
              key="agentStatus"
              title={agentStatusRow.label}
              subtitle={agentStatusRow.hint}
              value={agentStatusRow.status}
              leading={
                agentStatusRow.icon ? (
                  <agentStatusRow.icon size={16} color={iconColor} />
                ) : undefined
              }
              accessory={agentStatusRow.loading ? <WaitSpinner /> : undefined}
              disabled={agentStatusRow.disabled}
              busy={agentStatusRow.loading}
              onPress={agentStatusRow.onPress}
            />
          ) : null}
          {showAgentRows
            ? agentOptions.map((option) => (
                <ListRow
                  key={option.agent}
                  title={option.label}
                  leading={
                    <MobileAgentIcon
                      agentId={option.agent}
                      size={AGENT_MARK_SIZE}
                      custom={option.custom}
                      iconUrl={option.iconUrl}
                      iconMonochrome={option.iconMonochrome}
                      label={option.label}
                    />
                  }
                  value={
                    surfaceChoice?.selected !== 'chat' && option.chatOnly
                      ? t('session.sheets.chatOnly', 'Chat only')
                      : surfaceChoice?.selected === 'chat' && option.cliOnly
                        ? t('session.sheets.cliOnly', 'CLI only')
                        : undefined
                  }
                  onPress={() => closeAndRun(() => onCreateAgent(option))}
                />
              ))
            : null}
          {terminalShells.length > 0 ? (
            terminalShells.map((shell) => (
              <ListRow
                key={shell}
                title={t('session.sheets.terminalWithShell', 'Terminal: {{shell}}', {
                  shell: windowsShellLabel(shell, t)
                })}
                leading={<SquareTerminal size={16} color={iconColor} />}
                onPress={() => closeAndRun(() => onCreateTerminal(shell))}
              />
            ))
          ) : (
            <ListRow
              key="terminal"
              title={t('session.sheets.terminal', 'Terminal')}
              leading={<SquareTerminal size={16} color={iconColor} />}
              onPress={() => closeAndRun(() => onCreateTerminal())}
            />
          )}
          {canCreateBrowser ? (
            <ListRow
              key="browser"
              title={t('session.sheets.browser', 'Browser')}
              leading={<Globe size={16} color={iconColor} />}
              onPress={() => closeThen(onCreateBrowser)}
            />
          ) : null}
          {canCreateBrowser && browserProfileLabel !== null ? (
            <ListRow
              key="browserProfile"
              title={t('session.browserProfile.title', 'Profile')}
              leading={<UserRound size={16} color={iconColor} />}
              value={browserProfileLabel}
              picker
              onPress={() => closeThen(onChooseBrowserProfile)}
            />
          ) : null}
          {canCreateMarkdownNote ? (
            <ListRow
              key="markdownNote"
              title={t('session.sheets.markdownNote', 'Markdown note')}
              leading={<FileText size={16} color={iconColor} />}
              onPress={() => closeAndRun(onCreateMarkdownNote)}
            />
          ) : null}
        </ListGroup>
      </RisenSheetRows>
    </BottomDrawer>
  )
}

// An agent's mark is drawn a little larger than the 16 pt icons, in the same 24 pt slot.
const AGENT_MARK_SIZE = 18

const stylesSheet = themedStyleSheet(() => ({
  surfaceChoice: { marginTop: spacing.lg },
  underChoice: { marginTop: spacing.md },
  actions: { marginTop: spacing.lg }
}))
