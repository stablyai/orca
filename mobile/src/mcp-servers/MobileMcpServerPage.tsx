// One server's page: how it connects (its account, or its command or address), where it's on, a
// switch per installed agent, and Remove. A server from a plugin is the plugin's to change or remove.
import { useRef, useState, type ReactNode } from 'react'
import { View, type HostInstance } from 'react-native'
import { KeyRound, LogOut, MoreHorizontal, RefreshCw } from 'lucide-react-native'
import type { BotToolInput } from '#shared/bot-tools'
import { botToolSignInUnreadable } from '#shared/bot-tool-sign-in'
import { MobileSwitch } from '../components/controls/MobileSwitch'
import { ListRow } from '../components/list/ListGroup'
import { NavBarButton } from '../components/nav-bar/NavBarButton'
import { PullDownMenu } from '../components/nav-bar/PullDownMenu'
import { Presence } from '../components/motion/AutoHeight'
import { SheetPrimaryButton } from '../components/sheets/SheetPrimaryButton'
import { intlLocaleFor } from '../i18n/ui-intl-locale'
import { useMobileTranslation, useMobileUiLocale } from '../i18n/use-mobile-translation'
import { SettingsSection } from '../settings/settings-screen-frame'
import { spacing } from '../theme/mobile-theme'
import { useMobileColors } from '../theme/use-mobile-color-scheme'
import type { RpcClient } from '../transport/rpc/rpc-client-contract'
import type { PhoneMcpServer, PhoneMcpServerList } from './mcp-server-operations'
import { mcpDetailRows, McpStatusDot } from './mcp-server-row-parts'
import { McpPageFrame } from './McpPageFrame'
import { MobileMcpSecretSheet } from './MobileMcpSecretSheet'
import {
  mcpCatalogEntryOf,
  mcpServerAddress,
  mcpServerTitle,
  mcpWorkspacesValue
} from './mcp-server-words'
import type { useMcpServerActions } from './use-mcp-server-actions'
import { McpServerAgentsSection } from './McpServerAgentsSection'
import { McpServerSharedProcessSection } from './McpServerSharedProcessSection'
import { useMcpServerDetails } from './use-mcp-server-details'

type Actions = ReturnType<typeof useMcpServerActions>

export function MobileMcpServerPage(props: {
  client: RpcClient | null
  server: PhoneMcpServer
  list: PhoneMcpServerList
  agents: readonly string[] | null
  agentsFailed: boolean
  /** Null while they are read again. */
  onRetryAgents: (() => void) | null
  workspaceNames: ReadonlyMap<string, string> | null
  online: boolean
  banner?: ReactNode
  actions: Actions
  /** Null while the list stands beside this page. */
  onBack: (() => void) | null
  onWorkspaces: () => void
  onSignIn: () => void
  onFooterHeight: (height: number) => void
}) {
  const t = useMobileTranslation()
  const intlLocale = intlLocaleFor(useMobileUiLocale())
  const colors = useMobileColors()
  const { server, actions, list } = props
  const title = mcpServerTitle(server)
  const [detailsRevision, setDetailsRevision] = useState(0)
  const details = useMcpServerDetails(props.client, server, props.online, detailsRevision)
  const moreRef = useRef<HostInstance>(null)
  const [menuOpen, setMenuOpen] = useState(false)
  const [editingSecret, setEditingSecret] = useState<{ key: string } | null>(null)
  const [savingSecret, setSavingSecret] = useState(false)
  const savingSecretRef = useRef(false)
  const signIn = server.signIn
  const keyMissing = server.keyMissing === true
  const needsSignIn = !keyMissing && signIn !== undefined && signIn.state !== 'signed-in'
  const unreadable = botToolSignInUnreadable(signIn)
  const canSignIn = needsSignIn && server.transport === 'http'
  const canRecoverSecret = (unreadable || keyMissing) && details !== null && !server.plugin
  const locked = !props.online
  const agents = props.agents ?? []
  // An entry that doesn't open has no sign-in to sign out of; the footer signs in over it.
  const menu =
    signIn && !keyMissing && signIn.state !== 'signed-out' && !unreadable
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
  const noAccount = !signIn && !keyMissing
  const isHttpDetails = details !== null && 'url' in details.server
  const enabled = actions.enabledOn(server)
  return (
    <McpPageFrame
      title={title}
      subtitle={mcpServerAddress(server, true)}
      banner={props.banner}
      onBack={props.onBack}
      onFooterHeight={props.onFooterHeight}
      trailing={
        menu.length > 0 ? (
          <NavBarButton
            ref={moreRef}
            icon={MoreHorizontal}
            accessibilityLabel={t('mcpServers.moreFor', 'More for {{name}}', { name: title })}
            onPress={() => setMenuOpen(true)}
            active={menuOpen}
            disabled={locked}
          />
        ) : undefined
      }
      footer={
        canSignIn ? (
          <SheetPrimaryButton
            label={t('mcpServers.signIn', 'Sign in')}
            disabled={locked}
            onPress={props.onSignIn}
          />
        ) : undefined
      }
    >
      <SettingsSection first>
        <ListRow
          key="enabled"
          title={t('mcpServers.enabled', 'Enabled')}
          subtitle={
            enabled
              ? undefined
              : t(
                  'mcpServers.disabledNote',
                  'Off for all agents and workspaces. Saved settings and sign-in are kept.'
                )
          }
          subtitleLines={2}
          accessory={
            <MobileSwitch
              value={enabled}
              disabled={locked}
              accessibilityLabel={t('mcpServers.enabled', 'Enabled')}
              onValueChange={(next) => actions.setEnabled(server, next)}
            />
          }
        />
      </SettingsSection>
      {signIn || keyMissing ? (
        <SettingsSection>
          <ListRow
            key="account"
            title={
              unreadable || keyMissing
                ? t('mcpServers.credentials', 'Credentials')
                : t('mcpServers.account', 'Account')
            }
            subtitle={
              keyMissing
                ? t('bots.tools.keyMissing', 'Saved key is missing')
                : unreadable
                  ? server.transport === 'command'
                    ? t(
                        'mcpServers.unreadableCommand',
                        'Saved environment values can’t be opened. Re-enter them below.'
                      )
                    : t(
                        'mcpServers.unreadableHttp',
                        'Saved sign-in or key can’t be opened. Sign in again, or re-enter its headers below.'
                      )
                  : signIn?.state === 'lost'
                    ? t('mcpServers.signInAgain', 'Sign in again')
                    : needsSignIn
                      ? t('mcpServers.needsSignIn', 'Needs sign-in')
                      : undefined
            }
            subtitleIcon={needsSignIn || keyMissing ? <McpStatusDot tone="amber" /> : undefined}
            subtitleLines={3}
            value={needsSignIn || keyMissing ? undefined : t('mcpServers.signedIn', 'Signed in')}
          />
          {unreadable || keyMissing ? null : workspacesRow}
        </SettingsSection>
      ) : null}
      <Presence>
        {details ? (
          <View style={noAccount && { paddingBottom: spacing.lg }}>
            <SettingsSection>
              {mcpDetailRows(details, t)}
              {canRecoverSecret ? (
                <ListRow
                  key="reenter-secret"
                  title={
                    isHttpDetails
                      ? t('mcpServers.reenterHeader', 'Re-enter headers')
                      : t('mcpServers.reenterEnv', 'Re-enter environment value')
                  }
                  leading={<KeyRound size={17} color={colors.textMuted} />}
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
            </SettingsSection>
          </View>
        ) : null}
      </Presence>
      {!signIn || unreadable || keyMissing ? (
        <SettingsSection>{workspacesRow}</SettingsSection>
      ) : null}
      <McpServerAgentsSection
        server={server}
        agents={agents}
        agentsFailed={props.agentsFailed}
        onRetry={props.onRetryAgents}
        agentProblems={list.agentProblems}
        locked={locked}
        actions={actions}
      />
      {server.transport === 'command' ? (
        <McpServerSharedProcessSection
          on={actions.sharedOn(server)}
          disabled={locked}
          onChange={(shared) => actions.setShared(server, shared)}
        />
      ) : null}
      {server.plugin ? null : (
        <SettingsSection>
          <ListRow
            title={t('mcpServers.removeServer', 'Remove server')}
            destructive
            disabled={locked}
            onPress={() => actions.remove(server, () => props.onBack?.())}
          />
        </SettingsSection>
      )}
      <PullDownMenu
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
