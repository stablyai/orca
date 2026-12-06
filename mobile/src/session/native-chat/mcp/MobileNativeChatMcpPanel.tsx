import { ChevronRight, X } from 'lucide-react-native'
import type {
  AgentSessionMcpOperation,
  AgentSessionMcpServer
} from '../../../../../src/shared/agent-session/options/protocol/agent-session-mcp'
import type { AgentSessionMcpPanelState } from '../../../../../src/shared/agent-session/view/use-agent-session-mcp-panel'
import {
  agentSessionMcpRowFailure,
  agentSessionMcpShownStatus,
  agentSessionMcpServerDisplayName,
  groupAgentSessionMcpServers,
  ORCA_MCP_SOURCE
} from '../../../../../src/shared/agent-session/view/agent-session-mcp-server-presentation'
import type { Translate } from '../../../i18n/mobile-i18n'
import { useMobileTranslation } from '../../../i18n/use-mobile-translation'
import { IconButton } from '../../../ui/components/IconButton'
import { Switch } from '../../../ui/components/Switch'
import { Text } from '../../../ui/components/Text'
import { Icon } from '../../../ui/icon'
import {
  ActivityIndicator,
  MotionSurface,
  Pressable,
  ScrollView,
  View
} from '../../../ui/primitives'
import { pressFillStyle } from '../../../ui/press'
import { useUiColors } from '../../../ui/theme/use-ui-colors'
import { DOCK_TAB_CLASS } from '../input/mobile-native-chat-dock-classes'
import {
  mobileMcpServerStatusLine,
  mobileMcpSourceLabel,
  mobileMcpTraySummary
} from './mobile-native-chat-mcp-server-copy'
import { MCP_CLASS } from './mobile-native-chat-mcp-panel-styles'
import { McpStatusMark as StatusMark } from './mobile-native-chat-mcp-status-mark'
import { McpButton } from './mobile-native-chat-mcp-button'
import { MobileNativeChatMcpPasteBox } from './MobileNativeChatMcpPasteBox'
import { useSignInLinkCopy } from '../../../bots/tools/use-sign-in-link-copy'
import { useHostUpdateNoticeTarget } from '../../../host-update-notice/HostUpdateNotice'

type McpAction = Exclude<AgentSessionMcpOperation, { action: 'status' }>

export type MobileNativeChatMcpPanelProps = AgentSessionMcpPanelState & {
  run: (operation: McpAction) => void
  retry: () => void
  dismissSignIn: () => void
  openUrl: (url: string) => void
  onClose: () => void
  /** Opens the host's MCP servers page; null on a host without one. */
  onManage?: (() => void) | null
  /** The chat's agent, as the header names it. */
  agentLabel: string
  /** Opens Orca's own sign-in to a server it signs in to itself. */
  signInWithOrca?: (server: AgentSessionMcpServer) => void
  /** The server list's cap, so the tray and composer stay on screen above the keyboard. */
  listMaxHeight: number
}

/** The `/mcp` tray on the composer's top edge: a summary line over the chat's MCP servers. */
export function MobileNativeChatMcpPanel(props: MobileNativeChatMcpPanelProps): React.JSX.Element {
  const colors = useUiColors()
  const t = useMobileTranslation()
  const listed = props.result?.status === 'ok' && props.servers.length > 0
  const summary = listed ? mobileMcpTraySummary(props.servers, props.signIn, t) : []
  return (
    <View className={DOCK_TAB_CLASS} testID="native-chat-mcp-tray">
      <View className={MCP_CLASS.header}>
        <Text variant="caption" tone="muted" numberOfLines={1} className="min-w-0 flex-1">
          <Text variant="caption" weight="semibold">
            {t('chat.mcp.title', 'MCP servers')}
          </Text>
          {summary.map((part) => (
            <Text key={part.text} variant="caption" tone="muted">
              {' · '}
              <Text variant="caption" tone={part.attention ? 'warning' : 'muted'}>
                {part.text}
              </Text>
            </Text>
          ))}
        </Text>
        {props.result === null ? (
          <ActivityIndicator size="small" color={colors.mutedForeground} />
        ) : null}
        <IconButton
          icon={X}
          accessibilityLabel={t('common.close', 'Close')}
          onPress={props.onClose}
        />
      </View>
      <McpTrayBody {...props} t={t} />
      {props.onManage ? (
        <Pressable accessibilityRole="link" onPress={props.onManage}>
          {({ pressed }) => (
            <MotionSurface
              className={MCP_CLASS.footer}
              style={pressFillStyle(pressed, colors.fillPressed)}
            >
              <Text variant="footnote" weight="medium" tone="muted">
                {t('chat.mcp.manage', 'Manage MCP servers')}
              </Text>
              <Icon icon={ChevronRight} size={16} color={colors.mutedForeground} />
            </MotionSurface>
          )}
        </Pressable>
      ) : null}
    </View>
  )
}

function McpTrayBody(props: MobileNativeChatMcpPanelProps & { t: Translate }) {
  const { result, servers, t } = props
  if (result === null) {
    return null
  }
  if (result.status === 'unsupported') {
    return <McpHostUpdateNotice t={t} />
  }
  if (result.status === 'failed') {
    return (
      <Notice
        text={result.message ?? t('chat.mcp.readFailed', "Couldn't load MCP servers.")}
        action={
          <McpButton label={t('chat.mcp.retry', 'Retry')} tone="secondary" onPress={props.retry} />
        }
      />
    )
  }
  if (result.status === 'ok' && servers.length === 0) {
    return <Notice text={t('chat.mcp.empty', 'No MCP servers are set up for this chat.')} />
  }
  // An agent at rest lists what its next start gets; one that reports no status says so.
  const notice =
    result.status === 'not-running'
      ? t('chat.mcp.notRunning', 'MCP servers connect when you send your next message.')
      : servers.some((server) => server.status === 'unreported')
        ? t('chat.mcp.unreported', "{{agent}} doesn't report connection status.", {
            agent: props.agentLabel
          })
        : null
  return (
    <>
      {notice ? <Notice text={notice} /> : null}
      {servers.length > 0 ? <McpServerList {...props} /> : null}
    </>
  )
}

function McpServerList(props: MobileNativeChatMcpPanelProps & { t: Translate }) {
  const { servers, t } = props
  const groups = groupAgentSessionMcpServers(servers)
  const withOrca = groups.some((group) => group.source === ORCA_MCP_SOURCE)
  return (
    <ScrollView
      className={MCP_CLASS.list}
      style={{ maxHeight: props.listMaxHeight }}
      contentContainerClassName="pb-1"
      keyboardShouldPersistTaps="handled"
      nestedScrollEnabled
    >
      {groups.map((group) => (
        <View key={group.source ?? ''}>
          {/* Servers the agent reports no source for are its own; under Orca's, say whose. */}
          {group.source === null && !withOrca ? null : (
            <Text variant="footnote" tone="muted" className={MCP_CLASS.groupLabel}>
              {group.source === null ? props.agentLabel : mobileMcpSourceLabel(group.source, t)}
            </Text>
          )}
          {group.servers.map((server) => (
            <McpServerRow key={server.name} server={server} {...props} />
          ))}
        </View>
      ))}
    </ScrollView>
  )
}

/** The shared update notice in the tray's own shape: the computer's name and its one action. */
function McpHostUpdateNotice({ t }: { t: Translate }) {
  const target = useHostUpdateNoticeTarget()
  return (
    <Notice
      text={t('chat.mcp.needsNewerOrca', 'Update Orca on {{host}} to manage MCP servers here.', {
        host: target.name
      })}
      action={
        target.action ? (
          <McpButton label={target.action.label} tone="secondary" onPress={target.action.onPress} />
        ) : undefined
      }
    />
  )
}

function Notice({ text, action }: { text: string; action?: React.ReactNode }) {
  return (
    <View className={MCP_CLASS.notice} accessibilityLiveRegion="polite">
      <Text variant="caption" tone="muted" className="flex-1">
        {text}
      </Text>
      {action}
    </View>
  )
}

function McpServerRow({
  server,
  pending,
  signIn,
  failure,
  run,
  dismissSignIn,
  openUrl,
  result,
  signInWithOrca,
  t
}: MobileNativeChatMcpPanelProps & { server: AgentSessionMcpServer; t: Translate }) {
  const mine = pending !== null && pending.server === server.name ? pending : null
  const signingIn = signIn?.server === server.name ? signIn : null
  const busy = pending !== null
  const withOrca = server.orca?.signsIn ? signInWithOrca : undefined
  const action =
    signingIn === null && (server.canSignIn || withOrca) && server.status === 'needs-auth'
      ? ({ action: 'signIn', server: server.name } as const)
      : server.canReconnect && agentSessionMcpShownStatus(server) === 'failed'
        ? ({ action: 'reconnect', server: server.name } as const)
        : null
  // A toggle in flight shows where it is going.
  const enabled = mine?.action === 'toggle' ? mine.enabled : server.status !== 'disabled'
  const refusal = agentSessionMcpRowFailure(server, failure, signingIn)
  const finishExternal = (): void => run({ action: 'reconnect', server: server.name })
  // This phone's shell can't open a link this long: the page is copied for the browser instead.
  const linkCopy = useSignInLinkCopy(signingIn?.url ?? null)
  const copying = signingIn !== null && !linkCopy.opensHere
  const copyLink = copying ? (
    <McpButton
      label={linkCopy.copied ? t('common.copied', 'Copied') : t('chat.mcp.copyLink', 'Copy link')}
      tone="plain"
      onPress={linkCopy.copyLink}
    />
  ) : null
  return (
    <View>
      <View className={MCP_CLASS.row}>
        <View className={MCP_CLASS.mark}>
          <StatusMark status={signingIn ? 'pending' : agentSessionMcpShownStatus(server)} />
        </View>
        <Text variant="subhead" weight="medium" numberOfLines={1} className="max-w-[45%] shrink">
          {agentSessionMcpServerDisplayName(server)}
        </Text>
        <Text
          variant="footnote"
          tone={!signingIn && agentSessionMcpShownStatus(server) === 'failed' ? 'danger' : 'muted'}
          numberOfLines={1}
          className="min-w-0 flex-1"
        >
          {copying
            ? '' // The phone can't open this link, so nothing here offers to; Copy link does.
            : signingIn
              ? signingIn.finish === 'external'
                ? t('chat.mcp.status.finishOnPage', 'Finish on the page that opened')
                : t('chat.mcp.status.waitingForSignIn', 'Waiting for sign-in…')
              : result?.status === 'not-running' && server.status === 'not-started'
                ? '' // The notice above already says they connect on the next message.
                : mobileMcpServerStatusLine(server, t)}
        </Text>
        {signingIn ? (
          <>
            {copyLink}
            {signingIn.finish === 'external' ? (
              <McpButton
                label={t('common.done', 'Done')}
                tone="primary"
                busy={mine?.action === 'reconnect'}
                disabled={busy}
                onPress={finishExternal}
              />
            ) : copying ? null : (
              <McpButton
                label={t('chat.mcp.openAgain', 'Open again')}
                tone="plain"
                onPress={() => openUrl(signingIn.url)}
              />
            )}
            <McpButton label={t('common.cancel', 'Cancel')} tone="plain" onPress={dismissSignIn} />
          </>
        ) : (
          <>
            {action ? (
              <McpButton
                label={
                  action.action === 'signIn'
                    ? t('chat.mcp.signIn', 'Sign in')
                    : t('chat.mcp.reconnect', 'Reconnect')
                }
                tone={action.action === 'signIn' ? 'primary' : 'secondary'}
                busy={mine?.action === action.action}
                disabled={busy}
                onPress={() =>
                  withOrca && action.action === 'signIn' ? withOrca(server) : run(action)
                }
              />
            ) : null}
            {server.canToggle && server.orcaChange !== 'removed' ? (
              <Switch
                value={enabled}
                disabled={busy}
                accessibilityLabel={t('chat.mcp.toggleLabel', 'Use {{name}}', {
                  name: server.name
                })}
                onValueChange={(next) =>
                  run({ action: 'toggle', server: server.name, enabled: next })
                }
              />
            ) : null}
          </>
        )}
      </View>
      {copying && signingIn.finish === 'external' ? (
        <Text variant="caption" tone="muted" className={MCP_CLASS.underName}>
          {t(
            'chat.mcp.finishInBrowser',
            'Open the copied link in your browser, finish there, then tap Done.'
          )}
        </Text>
      ) : null}
      {linkCopy.copyFailed ? (
        <Text
          variant="caption"
          tone="danger"
          className={MCP_CLASS.underName}
          accessibilityLiveRegion="polite"
        >
          {t('chat.mcp.copyFailed', 'Couldn’t copy the link.')}
        </Text>
      ) : null}
      {refusal ? (
        <Text
          variant="caption"
          tone="danger"
          className={MCP_CLASS.underName}
          accessibilityLiveRegion="polite"
        >
          {refusal.kind === 'signInUnfinished'
            ? copying
              ? t(
                  'chat.mcp.signInUnfinishedInBrowser',
                  "Sign-in isn't finished yet. Finish it in your browser, then tap Done."
                )
              : t(
                  'chat.mcp.signInUnfinished',
                  "Sign-in isn't finished yet. Finish it on the page that opened, then tap Done."
                )
            : refusal.kind === 'stillFailing'
              ? t('chat.mcp.stillFailing', 'Still failing after reconnecting.')
              : (refusal.message ?? t('chat.mcp.actionFailed', "Couldn't do that. Try again."))}
        </Text>
      ) : null}
      {signingIn?.finish === 'callback' ? (
        <MobileNativeChatMcpPasteBox
          key={signingIn.url}
          signIn={signingIn}
          copying={copying}
          pending={mine}
          busy={busy}
          run={run}
          t={t}
        />
      ) : null}
    </View>
  )
}
