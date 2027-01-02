import { Pressable, ScrollView, Text, View } from 'react-native'
import { ChevronRight, X } from 'lucide-react-native'
import type {
  AgentSessionMcpOperation,
  AgentSessionMcpServer
} from '#shared/agent-session/options/protocol/agent-session-mcp'
import type { AgentSessionMcpPanelState } from '#shared/agent-session/view/use-agent-session-mcp-panel'
import {
  agentSessionMcpRowFailure,
  agentSessionMcpShownStatus,
  agentSessionMcpServerDisplayName,
  groupAgentSessionMcpServers,
  ORCA_MCP_SOURCE
} from '#shared/agent-session/view/agent-session-mcp-server-presentation'
import { MobileSwitch } from '../../../components/controls/MobileSwitch'
import type { Translate } from '../../../i18n/mobile-i18n'
import { useMobileTranslation } from '../../../i18n/use-mobile-translation'
import { spacing } from '../../../theme/mobile-theme'
import { useMobileColors } from '../../../theme/use-mobile-color-scheme'
import { queuedMessageStylesSheet } from '../input/queued-messages/mobile-native-chat-queued-message-styles'
import { trayStripStylesSheet } from '../input/tasks/mobile-native-chat-tray-strip-styles'
import {
  mobileMcpServerStatusLine,
  mobileMcpSourceLabel,
  mobileMcpTraySummary
} from './mobile-native-chat-mcp-server-copy'
import { mcpPanelStylesSheet as stylesSheet } from './mobile-native-chat-mcp-panel-styles'
import { McpStatusMark as StatusMark } from './mobile-native-chat-mcp-status-mark'
import { McpButton } from './mobile-native-chat-mcp-button'
import { hostCopyMessageText } from '../host-copy-text'
import { MobileNativeChatMcpPasteBox } from './MobileNativeChatMcpPasteBox'
import { useThemedStyles } from '../../../theme/themed-styles'
import { useSignInLinkCopy } from '../../../bots/tools/use-sign-in-link-copy'
import { useHostUpdateNoticeTarget } from '../../../host-update-notice/HostUpdateNotice'
import { WaitSpinner } from '../../../components/feedback/WaitSpinner'

type McpAction = Exclude<AgentSessionMcpOperation, { action: 'status' }>

type MobileNativeChatMcpPanelProps = AgentSessionMcpPanelState & {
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
  const queuedMessageStyles = useThemedStyles(queuedMessageStylesSheet)
  const styles = useThemedStyles(stylesSheet)
  const colors = useMobileColors()
  const t = useMobileTranslation()
  const listed = props.result?.status === 'ok' && props.servers.length > 0
  const summary = listed ? mobileMcpTraySummary(props.servers, props.signIn, t) : []
  return (
    <View
      style={[queuedMessageStyles.box, queuedMessageStyles.composerTab]}
      testID="native-chat-mcp-tray"
    >
      <View style={styles.header}>
        <Text style={styles.headerText} numberOfLines={1}>
          <Text style={styles.title}>{t('chat.mcp.title', 'MCP servers')}</Text>
          {summary.map((part) => (
            <Text key={part.text}>
              <Text style={styles.summary}>{' · '}</Text>
              <Text style={[styles.summary, part.attention && styles.summaryAttention]}>
                {part.text}
              </Text>
            </Text>
          ))}
        </Text>
        {props.result === null ? <WaitSpinner color={colors.textMuted} /> : null}
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={t('common.close', 'Close')}
          hitSlop={spacing.xs}
          style={({ pressed }) => [styles.close, pressed && styles.pressed]}
          onPress={props.onClose}
        >
          <X size={16} color={colors.textMuted} strokeWidth={2} />
        </Pressable>
      </View>
      <McpTrayBody {...props} t={t} />
      {props.onManage ? (
        <Pressable
          accessibilityRole="link"
          style={({ pressed }) => [styles.footer, pressed && styles.pressed]}
          onPress={props.onManage}
        >
          <Text style={styles.footerText}>{t('chat.mcp.manage', 'Manage MCP servers')}</Text>
          <ChevronRight size={15} color={colors.textMuted} strokeWidth={2.2} />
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
  const trayStripStyles = useThemedStyles(trayStripStylesSheet)
  const styles = useThemedStyles(stylesSheet)
  const { servers, t } = props
  const groups = groupAgentSessionMcpServers(servers)
  const withOrca = groups.some((group) => group.source === ORCA_MCP_SOURCE)
  return (
    <ScrollView
      style={[styles.list, { maxHeight: props.listMaxHeight }]}
      contentContainerStyle={styles.listContent}
      keyboardShouldPersistTaps="handled"
      nestedScrollEnabled
    >
      {groups.map((group) => (
        <View key={group.source ?? ''}>
          {/* Servers the agent reports no source for are its own; under Orca's, say whose. */}
          {group.source === null && !withOrca ? null : (
            <Text style={[trayStripStyles.groupLabel, styles.groupLabel]}>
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
  const styles = useThemedStyles(stylesSheet)
  return (
    <View style={styles.notice} accessibilityLiveRegion="polite">
      <Text style={styles.noticeText}>{text}</Text>
      {action}
    </View>
  )
}

function mcpRowStatusText(
  server: AgentSessionMcpServer,
  signingIn: AgentSessionMcpPanelState['signIn'],
  { copying, atRest }: { copying: boolean; atRest: boolean },
  t: Translate
): string {
  if (copying) {
    return '' // The phone can't open this link, so nothing here offers to; Copy link does.
  }
  if (signingIn) {
    return signingIn.finish === 'external'
      ? t('chat.mcp.status.finishOnPage', 'Finish on the page that opened')
      : t('chat.mcp.status.waitingForSignIn', 'Waiting for sign-in…')
  }
  if (atRest && server.status === 'not-started') {
    return '' // The notice above already says they connect on the next message.
  }
  return mobileMcpServerStatusLine(server, t)
}

function mcpRowFailureText(
  refusal: NonNullable<ReturnType<typeof agentSessionMcpRowFailure>>,
  copying: boolean,
  t: Translate
): string {
  if (refusal.kind === 'signInUnfinished') {
    return copying
      ? t(
          'chat.mcp.signInUnfinishedInBrowser',
          "Sign-in isn't finished yet. Finish it in your browser, then tap Done."
        )
      : t(
          'chat.mcp.signInUnfinished',
          "Sign-in isn't finished yet. Finish it on the page that opened, then tap Done."
        )
  }
  if (refusal.kind === 'stillFailing') {
    return t('chat.mcp.stillFailing', 'Still failing after reconnecting.')
  }
  return refusal.message === null
    ? t('chat.mcp.actionFailed', "Couldn't do that. Try again.")
    : hostCopyMessageText(refusal.message, t)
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
  const styles = useThemedStyles(stylesSheet)
  const mine = pending !== null && pending.server === server.name ? pending : null
  const signingIn = signIn?.server === server.name ? signIn : null
  const busy = pending !== null
  const shownStatus = agentSessionMcpShownStatus(server)
  const withOrca = server.orca?.signsIn ? signInWithOrca : undefined
  const action =
    signingIn === null && (server.canSignIn || withOrca) && server.status === 'needs-auth'
      ? ({ action: 'signIn', server: server.name } as const)
      : server.canReconnect && shownStatus === 'failed'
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
      <View style={styles.row}>
        <View style={styles.mark}>
          <StatusMark status={signingIn ? 'pending' : shownStatus} />
        </View>
        <Text style={styles.name} numberOfLines={1}>
          {agentSessionMcpServerDisplayName(server)}
        </Text>
        <Text
          style={[
            styles.statusLine,
            !signingIn && shownStatus === 'failed' && styles.statusLineFailed
          ]}
          numberOfLines={1}
        >
          {mcpRowStatusText(
            server,
            signingIn,
            { copying, atRest: result?.status === 'not-running' },
            t
          )}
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
              <MobileSwitch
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
        <Text style={styles.rowHint}>
          {t(
            'chat.mcp.finishInBrowser',
            'Open the copied link in your browser, finish there, then tap Done.'
          )}
        </Text>
      ) : null}
      {linkCopy.copyFailed ? (
        <Text style={styles.rowFailure} accessibilityLiveRegion="polite">
          {t('chat.mcp.copyFailed', 'Couldn’t copy the link.')}
        </Text>
      ) : null}
      {refusal ? (
        <Text style={styles.rowFailure} accessibilityLiveRegion="polite">
          {mcpRowFailureText(refusal, copying, t)}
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
