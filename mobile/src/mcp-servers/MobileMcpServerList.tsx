// The host's MCP servers: yours (with Add), a plugin's, and the ones set up inside its agents, each
// group a grouped list like Settings › Tools, with the agents a server is on for on the right.
import { useRef, useState } from 'react'
import type { HostInstance } from 'react-native'
import { ArrowDownToLine, Copy, MoreHorizontal, Plus } from 'lucide-react-native'
import {
  botToolProblemOwnWords,
  botToolProblemText,
  type BotToolProblem
} from '../../../src/shared/bot-tools'
import { botToolSignInUnreadable } from '../../../src/shared/bot-tool-sign-in'
import { mcpMoveRemovesFrom } from '../../../src/shared/mcp-servers/mcp-servers'
import { intlLocaleFor } from '../i18n/ui-intl-locale'
import { useMobileTranslation, useMobileUiLocale } from '../i18n/use-mobile-translation'
import { IconButton } from '../ui/components/IconButton'
import { ListRow } from '../ui/components/ListRow'
import { ListSection } from '../ui/components/ListSection'
import { Menu } from '../ui/components/Menu'
import { Icon } from '../ui/icon'
import { View } from '../ui/primitives'
import { useUiColors } from '../ui/theme/use-ui-colors'
import type { PhoneDiscoveredMcpServer, PhoneMcpServer } from './mcp-server-operations'
import { McpListRow } from './mcp-list-row'
import { McpServerMark, mcpLeading } from './mcp-server-row-parts'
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
  online: boolean
  onOpen: (server: PhoneMcpServer) => void
  onAdd: () => void
  onMove: (entry: PhoneDiscoveredMcpServer) => void
  onCopy: (entry: PhoneDiscoveredMcpServer) => void
}) {
  const t = useMobileTranslation()
  const colors = useUiColors()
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
      <ListSection header={t('mcpServers.yours', 'Yours')} first>
        {yours.map(row)}
        <ListRow
          key="add"
          title={t('mcpServers.addServer', 'Add a server')}
          tone="action"
          leading={mcpLeading(<Icon icon={Plus} size={20} color={colors.mutedForeground} />)}
          disabled={!props.online}
          onPress={props.onAdd}
        />
      </ListSection>
      {fromPlugins.length > 0 ? (
        <ListSection header={t('mcpServers.fromPlugins', 'From plugins')}>
          {fromPlugins.map(row)}
        </ListSection>
      ) : null}
      {props.discovered && props.discovered.length > 0 ? (
        <ListSection header={t('mcpServers.inYourAgents', 'In your agents')}>
          {props.discovered.map((entry) => (
            <DiscoveredRow
              key={entry.key}
              entry={entry}
              online={props.online}
              onMove={() => props.onMove(entry)}
              onCopy={() => props.onCopy(entry)}
            />
          ))}
        </ListSection>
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
  const t = useMobileTranslation()
  const intlLocale = intlLocaleFor(useMobileUiLocale())
  const { server, problem } = props
  const orcaNeedsSignIn = server.signIn !== undefined && server.signIn.state !== 'signed-in'
  const problemNeedsSignIn = !server.signIn && problem?.kind === 'sign-in'
  const needsSignIn = orcaNeedsSignIn || problemNeedsSignIn
  const canOrcaSignIn = orcaNeedsSignIn && server.transport === 'http'
  const failed = !needsSignIn && problem?.kind === 'failed'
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
    <McpListRow
      title={mcpServerTitle(server)}
      subtitle={
        needsSignIn
          ? botToolSignInUnreadable(server.signIn)
            ? t('mcpServers.signInAgain', 'Sign in again')
            : t('mcpServers.needsSignIn', 'Needs sign-in')
          : failed
            ? failureText
            : line
      }
      dot={needsSignIn ? 'warning' : failed ? 'danger' : undefined}
      subtitleTone={failed ? 'danger' : undefined}
      // Orca's own sentence wraps in full; a host's failure keeps two lines.
      subtitleLines={ownWords ? 0 : failed ? 2 : 1}
      leading={mcpLeading(<McpServerMark server={server} />)}
      // Sign in reads as the row's value; the row opens the server's page, which leads with Sign in.
      // Orca's own sentence takes the row's full width, so it has no value beside it.
      value={
        ownWords
          ? undefined
          : canOrcaSignIn
            ? t('mcpServers.signIn', 'Sign in')
            : (mcpAgentsValue(server.agentsOff, props.agents, t) ?? undefined)
      }
      valueTone={canOrcaSignIn && props.online ? 'brand' : undefined}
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
  const t = useMobileTranslation()
  const intlLocale = intlLocaleFor(useMobileUiLocale())
  const anchor = useRef<HostInstance>(null)
  const [open, setOpen] = useState(false)
  const { entry } = props
  const agents = entry.agents.map(mcpAgentName).join(', ')
  const only =
    entry.projectNames.length > 0
      ? t('mcpServers.projectsOnly', '{{projects}} only', {
          projects: new Intl.ListFormat(intlLocale, { type: 'unit', style: 'short' }).format(
            entry.projectNames
          )
        })
      : null
  return (
    <ListRow
      title={entry.name}
      subtitle={[agents, only].filter(Boolean).join(' · ')}
      leading={mcpLeading(<McpServerMark server={entry} />)}
      trailing={
        entry.movable ? (
          <>
            {/* Pulls the 44 button's edge onto the row's 16 inset, where the icon sat. */}
            <View ref={anchor} collapsable={false} className="-mr-2.5">
              <IconButton
                icon={MoreHorizontal}
                onPress={() => setOpen(true)}
                disabled={!props.online}
                accessibilityLabel={t('mcpServers.moreFor', 'More for {{name}}', {
                  name: entry.name
                })}
              />
            </View>
            <Menu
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
