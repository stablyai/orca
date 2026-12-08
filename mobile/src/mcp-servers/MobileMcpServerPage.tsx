// One server's page: how it connects (its account, or its command or address), where it's on, a
// switch per installed agent, and Remove. A server from a plugin is the plugin's to change or remove.
import { useEffect, useRef, useState, type ReactNode } from 'react'
import type { HostInstance } from 'react-native'
import { useSafeAreaInsets } from 'react-native-safe-area-context'
import { KeyRound, LogOut, MoreHorizontal, RefreshCw } from 'lucide-react-native'
import type { BotToolDetails, BotToolInput } from '../../../src/shared/bot-tools'
import { botToolSignInUnreadable } from '../../../src/shared/bot-tool-sign-in'
import { MobileAgentIcon } from '../components/icons/MobileAgentIcon'
import { intlLocaleFor } from '../i18n/ui-intl-locale'
import { useMobileTranslation, useMobileUiLocale } from '../i18n/use-mobile-translation'
import { BottomToolbar } from '../ui/components/Bar'
import { IconButton } from '../ui/components/IconButton'
import { ListRow } from '../ui/components/ListRow'
import { ListSection } from '../ui/components/ListSection'
import { Menu } from '../ui/components/Menu'
import { Text } from '../ui/components/Text'
import { View } from '../ui/primitives'
import type { RpcClient } from '../transport/rpc/rpc-client-contract'
import {
  mcpServerDetailsRead,
  type PhoneMcpServer,
  type PhoneMcpServerList
} from './mcp-server-operations'
import { McpListRow } from './mcp-list-row'
import { McpDetailRow, mcpLeading, McpNote } from './mcp-server-row-parts'
import { McpPageFrame } from './McpPageFrame'
import { MobileMcpSecretSheet } from './MobileMcpSecretSheet'
import {
  mcpCatalogEntryOf,
  mcpServerAddress,
  mcpServerTitle,
  mcpWorkspacesValue
} from './mcp-server-words'
import { mcpAgentName, type useMcpServerActions } from './use-mcp-server-actions'

type Actions = ReturnType<typeof useMcpServerActions>

export function MobileMcpServerPage(props: {
  client: RpcClient | null
  server: PhoneMcpServer
  list: PhoneMcpServerList
  agents: readonly string[] | null
  agentsFailed: boolean
  workspaceNames: ReadonlyMap<string, string> | null
  online: boolean
  banner?: ReactNode
  actions: Actions
  onBack: () => void
  onWorkspaces: () => void
  onSignIn: () => void
}) {
  const t = useMobileTranslation()
  const intlLocale = intlLocaleFor(useMobileUiLocale())
  const insets = useSafeAreaInsets()
  const { server, actions, list } = props
  const title = mcpServerTitle(server)
  const [detailsRevision, setDetailsRevision] = useState(0)
  const details = useServerDetails(props.client, server, props.online, detailsRevision)
  const moreRef = useRef<HostInstance>(null)
  const [menuOpen, setMenuOpen] = useState(false)
  const [editingSecret, setEditingSecret] = useState<{ key: string } | null>(null)
  const [savingSecret, setSavingSecret] = useState(false)
  const savingSecretRef = useRef(false)
  const signIn = server.signIn
  const needsSignIn = signIn !== undefined && signIn.state !== 'signed-in'
  const unreadable = botToolSignInUnreadable(signIn)
  const canSignIn = needsSignIn && server.transport === 'http'
  const canRecoverSecret = unreadable && details !== null && !server.plugin
  const locked = !props.online
  const agents = props.agents ?? []
  const off = agents.filter((agent) => server.agentsOff.includes(agent))
  const allOn = agents.length > 0 && off.length === 0
  // An entry that doesn't open has no sign-in to sign out of; the footer signs in over it.
  const menu =
    signIn && signIn.state !== 'signed-out' && !unreadable
      ? [
          {
            id: 'again',
            label: t('mcpServers.signInAgain', 'Sign in again'),
            icon: RefreshCw,
            closeBeforePress: true,
            onPress: props.onSignIn
          },
          {
            id: 'out',
            label: t('mcpServers.signOut', 'Sign out'),
            icon: LogOut,
            closeBeforePress: true,
            onPress: () => actions.signOut(server)
          }
        ]
      : []
  const presetHeader = mcpCatalogEntryOf(server)?.headers?.[0]
  const saveSecret = async (config: BotToolInput) => {
    if (!details || savingSecretRef.current) {
      return
    }
    savingSecretRef.current = true
    setSavingSecret(true)
    try {
      if (await actions.update(server, details.version, config)) {
        setEditingSecret(null)
        setDetailsRevision((count) => count + 1)
      }
    } finally {
      savingSecretRef.current = false
      setSavingSecret(false)
    }
  }
  const workspacesRow = (
    <ListRow
      key="workspaces"
      title={t('mcpServers.workspaces', 'Workspaces')}
      value={mcpWorkspacesValue(server.workspaces, props.workspaceNames, t, intlLocale)}
      navigates
      disabled={locked}
      onPress={props.onWorkspaces}
    />
  )
  const isHttpDetails = details !== null && 'url' in details.server
  const agentsLocked = locked || actions.agentsBusy
  return (
    <McpPageFrame
      title={title}
      subtitle={mcpServerAddress(server, true)}
      banner={props.banner}
      onBack={props.onBack}
      trailing={
        menu.length > 0 ? (
          <View ref={moreRef} collapsable={false}>
            <IconButton
              icon={MoreHorizontal}
              accessibilityLabel={t('mcpServers.moreFor', 'More for {{name}}', { name: title })}
              onPress={() => setMenuOpen(true)}
              selected={menuOpen}
              disabled={locked}
            />
          </View>
        ) : undefined
      }
      footer={
        canSignIn ? (
          <BottomToolbar
            action={{
              label: t('mcpServers.signIn', 'Sign in'),
              disabled: locked,
              onPress: props.onSignIn
            }}
            bottomInset={insets.bottom}
          />
        ) : undefined
      }
    >
      {signIn ? (
        <ListSection
          first
          footer={
            unreadable
              ? server.transport === 'command'
                ? t(
                    'mcpServers.unreadableCommand',
                    'Saved environment values can’t be opened. Re-enter them below.'
                  )
                : t(
                    'mcpServers.unreadableHttp',
                    'Saved sign-in or key can’t be opened. Sign in again, or re-enter its headers below.'
                  )
              : undefined
          }
        >
          <ListRow
            key="account"
            title={
              unreadable
                ? t('mcpServers.credentials', 'Credentials')
                : t('mcpServers.account', 'Account')
            }
            status={
              unreadable
                ? undefined
                : needsSignIn
                  ? { label: t('mcpServers.needsSignIn', 'Needs sign-in'), tone: 'warning' }
                  : { label: t('mcpServers.signedIn', 'Signed in'), tone: 'success' }
            }
          />
          {unreadable ? null : workspacesRow}
        </ListSection>
      ) : null}
      {details ? (
        <ListSection first={!signIn}>
          {detailRows(details, t)}
          {canRecoverSecret ? (
            <ListRow
              key="reenter-secret"
              title={
                isHttpDetails
                  ? t('mcpServers.reenterHeader', 'Re-enter headers')
                  : t('mcpServers.reenterEnv', 'Re-enter environment value')
              }
              tone="action"
              leading={{ kind: 'icon', icon: KeyRound }}
              disabled={locked}
              onPress={() =>
                setEditingSecret({
                  key:
                    'url' in details.server
                      ? (details.server.headers[0]?.key ?? presetHeader?.key ?? '')
                      : (details.server.env[0]?.key ?? '')
                })
              }
            />
          ) : null}
        </ListSection>
      ) : null}
      {!signIn || unreadable ? (
        <ListSection first={!signIn && !details}>{workspacesRow}</ListSection>
      ) : null}
      {props.agentsFailed ? (
        <View className="pt-6">
          <Text
            variant="footnote"
            tone="muted"
            accessibilityRole="header"
            numberOfLines={1}
            className="px-8 pb-2"
          >
            {t('mcpServers.agents', 'Agents')}
          </Text>
          <McpNote error>
            {t('mcpServers.agentsUnread', 'Couldn’t read the agents on this computer.')}
          </McpNote>
        </View>
      ) : agents.length > 0 ? (
        <ListSection header={t('mcpServers.agents', 'Agents')}>
          {agents.map((agent) => {
            const problem = list.agentProblems?.[agent]
            const on = !server.agentsOff.includes(agent)
            const name = mcpAgentName(agent)
            return (
              <McpListRow
                key={agent}
                title={name}
                subtitle={
                  problem?.kind === 'blocked' && agent === 'claude'
                    ? t('mcpServers.agentBlocked', 'Blocked by your organization’s Claude settings')
                    : problem?.detail
                }
                dot={problem && problem.kind !== 'terminal-off' ? 'warning' : undefined}
                // Two lines at most, as the org-policy one takes.
                subtitleLines={2}
                leading={mcpLeading(<MobileAgentIcon agentId={agent} size={20} />)}
                disabled={agentsLocked}
                toggle={{
                  value: on,
                  disabled: agentsLocked,
                  accessibilityLabel: name,
                  onValueChange: (next) => actions.setAgents(server, [agent], next)
                }}
              />
            )
          })}
          {/* ListSection headers take no action, so Turn all on/off is the group's action row. */}
          {agents.length > 1 ? (
            <ListRow
              key="all"
              title={
                allOn
                  ? t('mcpServers.turnAllOff', 'Turn all off')
                  : t('mcpServers.turnAllOn', 'Turn all on')
              }
              tone="action"
              leading={mcpLeading(null)}
              disabled={agentsLocked}
              onPress={() =>
                allOn
                  ? actions.setAgents(server, agents, false)
                  : actions.setAgents(server, off, true)
              }
            />
          ) : null}
        </ListSection>
      ) : null}
      {server.transport === 'command' ? (
        <ListSection
          header={t('mcpServers.advanced', 'Advanced')}
          footer={t(
            'mcpServers.sharedProcessNote',
            'Uses less memory. Runs outside the workspace folder.'
          )}
        >
          <ListRow
            title={t('mcpServers.sharedProcess', 'Share one process across agents')}
            disabled={locked || actions.sharedBusy}
            toggle={{
              value: server.sharedProcess,
              disabled: locked || actions.sharedBusy,
              onValueChange: (next) => actions.setShared(server, next)
            }}
          />
        </ListSection>
      ) : null}
      {server.plugin ? null : (
        <ListSection>
          <ListRow
            title={t('mcpServers.removeServer', 'Remove server')}
            tone="destructive"
            disabled={locked}
            onPress={() => actions.remove(server, props.onBack)}
          />
        </ListSection>
      )}
      <Menu
        visible={menuOpen}
        anchorRef={moreRef}
        onClose={() => setMenuOpen(false)}
        groups={[menu]}
      />
      <MobileMcpSecretSheet
        server={server}
        details={details}
        initialKey={editingSecret?.key ?? null}
        saving={savingSecret}
        onClose={() => setEditingSecret(null)}
        onSave={(config) => void saveSecret(config)}
      />
    </McpPageFrame>
  )
}

/** How a server Orca doesn't sign in to runs: its command or address, with secrets as names only. */
function detailRows(details: BotToolDetails, t: ReturnType<typeof useMobileTranslation>) {
  const { server } = details
  if ('url' in server) {
    return [
      <McpDetailRow key="url" label={t('mcpServers.url', 'URL')} value={server.url} />,
      ...server.headers.map((header) => (
        <McpDetailRow key={`h:${header.key}`} label={header.key} value="" secret />
      ))
    ]
  }
  return [
    <McpDetailRow
      key="command"
      label={t('mcpServers.command', 'Command')}
      value={server.command}
    />,
    ...(server.args.length > 0
      ? [
          <McpDetailRow
            key="args"
            label={t('mcpServers.arguments', 'Arguments')}
            value={server.args.join(' ')}
          />
        ]
      : []),
    ...server.env.map((env) => (
      <McpDetailRow key={`e:${env.key}`} label={env.key} value="" secret />
    ))
  ]
}

/** The saved command or address, read when needed and retried when connection returns; null until read. */
function useServerDetails(
  client: RpcClient | null,
  server: PhoneMcpServer,
  online: boolean,
  revision: number
): BotToolDetails | null {
  const [loaded, setLoaded] = useState<{ key: string; details: BotToolDetails } | null>(null)
  const readsDetails = server.signIn === undefined || botToolSignInUnreadable(server.signIn)
  const key = `${server.id}\0${server.detail}\0${revision}`
  const succeeded = useRef<{ client: RpcClient; key: string } | null>(null)
  useEffect(() => {
    if (
      !client ||
      !online ||
      !readsDetails ||
      (succeeded.current?.client === client && succeeded.current.key === key)
    ) {
      return undefined
    }
    let live = true
    void mcpServerDetailsRead
      .request(client, { id: server.id })
      .then((reply) => {
        if (live) {
          succeeded.current = { client, key }
          setLoaded({ key, details: mcpServerDetailsRead.interpret(reply) })
        }
      })
      .catch(() => {})
    return () => {
      live = false
    }
  }, [client, key, online, readsDetails, server.id])
  return readsDetails && loaded?.key === key ? loaded.details : null
}
