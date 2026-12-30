// The host's MCP servers: yours (with Add), a plugin's, and the ones set up inside its agents, each
// group a grouped list like Settings › Tools, with the agents a server is on for on the right.
import { useRef, useState } from 'react'
import { Pressable, type HostInstance } from 'react-native'
import { ArrowDownToLine, Copy, MoreHorizontal, Plus } from 'lucide-react-native'
import {
  botToolProblemOwnWords,
  botToolProblemText,
  type BotToolProblem
} from '../../../src/shared/bot-tools'
import { botToolSignInUnreadable } from '../../../src/shared/bot-tool-sign-in'
import { mcpMoveRemovesFrom } from '../../../src/shared/mcp-servers/mcp-servers'
import { MobileSwitch } from '../components/controls/MobileSwitch'
import { LIST_LEADING_INSET, ListRow } from '../components/list/ListGroup'
import { PullDownMenu } from '../components/nav-bar/PullDownMenu'
import { intlLocaleFor } from '../i18n/ui-intl-locale'
import { formatList } from '../i18n/list-format'
import { useMobileTranslation, useMobileUiLocale } from '../i18n/use-mobile-translation'
import { SettingsSection } from '../settings/settings-screen-frame'
import { pressedStyle } from '../theme/mobile-theme'
import { useMobileColors } from '../theme/use-mobile-color-scheme'
import type { PhoneDiscoveredMcpServer, PhoneMcpServer } from './mcp-server-operations'
import { McpServerMark, McpStatusDot } from './mcp-server-row-parts'
import {
  isAllMcpWorkspaces,
  mcpAgentsValue,
  mcpServerAddress,
  mcpServerTitle,
  mcpWorkspacesValue
} from './mcp-server-words'
import { mcpAgentName } from './use-mcp-server-actions'

export function MobileMcpServerList(props: {
  servers: readonly PhoneMcpServer[]
  discovered: readonly PhoneDiscoveredMcpServer[] | null
  problems: Readonly<Record<string, BotToolProblem>>
  agents: readonly string[] | null
  workspaceNames: ReadonlyMap<string, string> | null
  useInAllBots?: boolean
  useInAllBotsBusy?: boolean
  onSetUseInAllBots?: (enabled: boolean) => void
  online: boolean
  onOpen: (server: PhoneMcpServer) => void
  onAdd: () => void
  onMove: (entry: PhoneDiscoveredMcpServer) => void
  onCopy: (entry: PhoneDiscoveredMcpServer) => void
}) {
  const t = useMobileTranslation()
  const colors = useMobileColors()
  const yours = props.servers.filter((server) => !server.plugin)
  const fromPlugins = props.servers.filter((server) => server.plugin)
  const row = (server: PhoneMcpServer) => (
    <McpServerRow
      key={server.id}
      server={server}
      problem={props.problems[server.id]}
      agents={props.agents}
      workspaceNames={props.workspaceNames}
      online={props.online}
      onOpen={() => props.onOpen(server)}
    />
  )
  return (
    <>
      <SettingsSection
        title={t('mcpServers.yours', 'Yours')}
        first
        separatorInset={LIST_LEADING_INSET}
      >
        {yours.map(row)}
        <ListRow
          key="add"
          title={t('mcpServers.addServer', 'Add a server')}
          leading={<Plus size={18} color={colors.textMuted} />}
          disabled={!props.online}
          onPress={props.onAdd}
        />
      </SettingsSection>
      {fromPlugins.length > 0 ? (
        <SettingsSection
          title={t('mcpServers.fromPlugins', 'From plugins')}
          separatorInset={LIST_LEADING_INSET}
        >
          {fromPlugins.map(row)}
        </SettingsSection>
      ) : null}
      {props.discovered && props.discovered.length > 0 ? (
        <SettingsSection
          title={t('mcpServers.inYourAgents', 'In your agents')}
          separatorInset={LIST_LEADING_INSET}
        >
          {props.discovered.map((entry) => (
            <DiscoveredRow
              key={entry.key}
              entry={entry}
              online={props.online}
              onMove={() => props.onMove(entry)}
              onCopy={() => props.onCopy(entry)}
            />
          ))}
        </SettingsSection>
      ) : null}
      {props.useInAllBots !== undefined && props.onSetUseInAllBots ? (
        <SettingsSection
          footer={t(
            'mcpServers.useInAllBotsDescription',
            'Turn on Your MCP servers for every bot on this host by default, including new bots. You can still override this per bot.'
          )}
        >
          <ListRow
            title={t('mcpServers.useInAllBots', 'Use in all bots')}
            accessory={
              <MobileSwitch
                value={props.useInAllBots}
                disabled={!props.online || props.useInAllBotsBusy === true}
                accessibilityLabel={t('mcpServers.useInAllBots', 'Use in all bots')}
                onValueChange={props.onSetUseInAllBots}
              />
            }
          />
        </SettingsSection>
      ) : null}
    </>
  )
}

function McpServerRow(props: {
  server: PhoneMcpServer
  problem: BotToolProblem | undefined
  agents: readonly string[] | null
  workspaceNames: ReadonlyMap<string, string> | null
  online: boolean
  onOpen: () => void
}) {
  const colors = useMobileColors()
  const t = useMobileTranslation()
  const intlLocale = intlLocaleFor(useMobileUiLocale())
  const { server, problem } = props
  // Only the host says a key is missing: an older host's unreadable entry may still be a sign-in.
  const keyMissing = server.keyMissing === true
  const orcaNeedsSignIn =
    !keyMissing && server.signIn !== undefined && server.signIn.state !== 'signed-in'
  const problemNeedsSignIn = !keyMissing && !server.signIn && problem?.kind === 'sign-in'
  const needsSignIn = orcaNeedsSignIn || problemNeedsSignIn
  const canOrcaSignIn = orcaNeedsSignIn && server.transport === 'http'
  const failed = !keyMissing && !needsSignIn && problem?.kind === 'failed'
  const where = isAllMcpWorkspaces(server.workspaces, props.workspaceNames)
    ? null
    : mcpWorkspacesValue(server.workspaces, props.workspaceNames, t, intlLocale)
  const line =
    server.plugin?.name ?? [mcpServerAddress(server, false), where].filter(Boolean).join(' · ')
  const problemText = botToolProblemText(problem, t)
  // Orca's own sentence wraps in full; host text keeps one line.
  const ownWords = failed && botToolProblemOwnWords(problem) && problemText !== undefined
  const failureText =
    problemText?.trim() ||
    (server.transport === 'command'
      ? t('mcpServers.commandFailed', 'Command not found')
      : t('mcpServers.cantReach', 'Can’t reach {{host}}', {
          host: mcpServerAddress(server, false)
        }))
  return (
    <ListRow
      emphasis="content"
      title={mcpServerTitle(server)}
      subtitle={
        keyMissing
          ? t('bots.tools.keyMissing', 'Saved key is missing')
          : needsSignIn
            ? botToolSignInUnreadable(server.signIn) || server.signIn?.state === 'lost'
              ? t('mcpServers.signInAgain', 'Sign in again')
              : t('mcpServers.needsSignIn', 'Needs sign-in')
            : failed
              ? failureText
              : line
      }
      subtitleIcon={
        keyMissing || needsSignIn ? (
          <McpStatusDot tone="amber" />
        ) : failed ? (
          <McpStatusDot tone="red" />
        ) : undefined
      }
      subtitleColor={failed ? colors.statusRed : undefined}
      subtitleLines={ownWords ? 0 : 1}
      leading={<McpServerMark server={server} />}
      leadingAlign={ownWords ? 'firstLine' : 'center'}
      // Sign in reads as the row's value; the row opens the server's page, which leads with Sign in.
      // Orca's own sentence takes the row's full width, so it has no value beside it.
      value={
        ownWords
          ? undefined
          : canOrcaSignIn
            ? t('mcpServers.signIn', 'Sign in')
            : (mcpAgentsValue(server.agentsOff, props.agents, t) ?? undefined)
      }
      valueColor={canOrcaSignIn && props.online ? colors.accentBlue : undefined}
      navigates
      onPress={props.onOpen}
    />
  )
}

function DiscoveredRow(props: {
  entry: PhoneDiscoveredMcpServer
  online: boolean
  onMove: () => void
  onCopy: () => void
}) {
  const colors = useMobileColors()
  const t = useMobileTranslation()
  const intlLocale = intlLocaleFor(useMobileUiLocale())
  const anchor = useRef<HostInstance>(null)
  const [open, setOpen] = useState(false)
  const { entry } = props
  const agents = entry.agents.map(mcpAgentName).join(', ')
  const only =
    entry.projectNames.length > 0
      ? t('mcpServers.projectsOnly', '{{projects}} only', {
          projects: formatList(t, entry.projectNames, intlLocale, { type: 'unit', style: 'short' })
        })
      : null
  return (
    <ListRow
      emphasis="content"
      title={entry.name}
      subtitle={[agents, only].filter(Boolean).join(' · ')}
      subtitleLines={1}
      leading={<McpServerMark server={entry} />}
      accessory={
        entry.movable ? (
          <>
            <Pressable
              ref={anchor}
              style={({ pressed }) => [{ padding: 7, marginRight: -7 }, pressed && pressedStyle]}
              onPress={() => setOpen(true)}
              disabled={!props.online}
              hitSlop={6}
              accessibilityRole="button"
              accessibilityLabel={t('mcpServers.moreFor', 'More for {{name}}', {
                name: entry.name
              })}
            >
              <MoreHorizontal size={18} color={colors.textSecondary} />
            </Pressable>
            <PullDownMenu
              visible={open}
              anchorRef={anchor}
              onClose={() => setOpen(false)}
              groups={[
                [
                  // Orca's list reaches none of its agents: Move would take nothing out.
                  ...(mcpMoveRemovesFrom(entry).length > 0
                    ? [
                        {
                          id: 'move',
                          label: t('mcpServers.moveToOrca', 'Move to Orca'),
                          icon: ArrowDownToLine,
                          closeBeforePress: true,
                          onPress: props.onMove
                        }
                      ]
                    : []),
                  {
                    id: 'copy',
                    label: t('mcpServers.copyToOrca', 'Copy to Orca'),
                    icon: Copy,
                    closeBeforePress: true,
                    onPress: props.onCopy
                  }
                ]
              ]}
            />
          </>
        ) : undefined
      }
    />
  )
}
