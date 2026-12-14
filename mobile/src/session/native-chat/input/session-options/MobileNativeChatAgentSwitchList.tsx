import { useEffect, useRef } from 'react'
import { ActivityIndicator, StyleSheet, View } from 'react-native'
import { useQueryClient } from '@tanstack/react-query'
import { ListGroup, ListRow } from '../../../../components/list/ListGroup'
import { useMobileTranslation } from '../../../../i18n/use-mobile-translation'
import type { Translate } from '../../../../i18n/mobile-i18n'
import { useOptionalHostProtocolGates } from '../../../../components/host-connection/host-protocol-gates-context'
import {
  reloadNewTabSettings,
  useMobileAgentLaunchQueries
} from '../../../agent-launch/mobile-agent-launch-queries'
import { newTabAgentOptionsFrom } from '../../../agent-launch/mobile-new-tab-agent-loader'
import { tuiAgentDisplayName } from '../../../../../../src/shared/agent-launch/catalog/tui-agent-display-names'
import type { RpcClient } from '../../../../transport/rpc/rpc-client-contract'
import { SessionOptionCaption, SessionOptionSummaryRow } from './MobileNativeChatSessionOptionRows'
import { useMobileColors } from '../../../../theme/use-mobile-color-scheme'
import { spacing } from '../../../../theme/mobile-theme'
import { mobileEffectivePermissionValue } from './mobile-native-chat-session-option-labels'
import { agentChatPermissionModes } from '../../../../../../src/shared/agent-launch/permissions/agent-chat-permission-support'
import type { SessionOptionDescriptor } from '../../../../../../src/shared/native-chat/input/native-chat-session-options'

/** A structured chat that can continue on another agent from its next send. */
export type MobileNativeChatAgentSwitch = {
  /** The agent the host reports the chat runs. */
  activeAgent: string
  /** The pick the next send carries, or the chat's own agent. */
  selectedAgent: string
  pick: (agent: string) => void
  /** Agents the host runs as a chat for this phone; undefined until read. */
  chatAgents: readonly string[] | undefined
  /** The read of `chatAgents` gave up for this connection. */
  chatAgentsFailed: boolean
  /** Reads `chatAgents` for an open Agent page; the cleanup lets a failed read retry next visit. */
  loadAgents: () => () => void
  client: RpcClient | null
  connected: boolean
  hostId: string
  worktreeId: string
}

/** The options sheet's Agent page id; descriptor ids never start with NUL. */
export const AGENT_SWITCH_PAGE = '\u0000agent'

export function mobileAgentSwitchLabel(agent: string): string {
  return tuiAgentDisplayName(agent) ?? agent
}

export function agentSwitchPending(agentSwitch: MobileNativeChatAgentSwitch | null): boolean {
  return agentSwitch !== null && agentSwitch.selectedAgent !== agentSwitch.activeAgent
}

/** The model pill names the agent a pending switch goes to: the next message runs on it. */
export function agentSwitchPillPrimary(
  agentSwitch: MobileNativeChatAgentSwitch | null,
  primary: string
): string {
  return agentSwitch && (agentSwitchPending(agentSwitch) || primary === '')
    ? mobileAgentSwitchLabel(agentSwitch.selectedAgent)
    : primary
}

/** The pill's spoken name when it is about the agent: a pending switch, or a chat whose only
 *  control is the agent. Undefined leaves the model or permission name. */
export function agentSwitchPillLabel(
  agentSwitch: MobileNativeChatAgentSwitch | null,
  agentOnly: boolean,
  primary: string,
  t: Translate,
  permission: { fullAccess: boolean; deferred: string | null | undefined } = {
    fullAccess: false,
    deferred: null
  }
): string | undefined {
  if (agentSwitchPending(agentSwitch)) {
    // The warning stays: Own, or an agent without approval modes, can still act without asking.
    const pending = permission.fullAccess
      ? t(
          'chat.agentSwitch.pillLabelFullAccess',
          'Agent, switching to {{agent}} on your next message, full access',
          { agent: primary }
        )
      : t('chat.agentSwitch.pillLabel', 'Agent, switching to {{agent}} on your next message', {
          agent: primary
        })
    return permission.deferred ? `${pending}, ${permission.deferred}` : pending
  }
  return agentSwitch && agentOnly
    ? t('chat.agentSwitch.pillLabelIdle', 'Agent, {{agent}}', { agent: primary })
    : undefined
}

/** Full access survives a pending switch as Own, or onto an agent with no approval modes, which
 *  never asks; the host turns an explicit Full access into Ask on any other agent. */
export function agentSwitchKeepsFullAccess(
  agentSwitch: MobileNativeChatAgentSwitch | null,
  permission: SessionOptionDescriptor | undefined
): boolean {
  return (
    !agentSwitch ||
    !agentSwitchPending(agentSwitch) ||
    agentChatPermissionModes(agentSwitch.selectedAgent) === null ||
    (permission?.kind.type === 'select' && permission.kind.currentValue === 'own')
  )
}

/** The option page to show, if any. A page the sheet can't show goes home while a switch is
 *  pending (a pick on the running agent's own page would be dropped) and closes otherwise. */
export function useAgentSwitchOptionPage(args: {
  page: string | null
  snapshot: readonly SessionOptionDescriptor[]
  permission: SessionOptionDescriptor | undefined
  agentSwitch: MobileNativeChatAgentSwitch | null
  home: string
  onNavigate: (page: string | null) => void
}): SessionOptionDescriptor | undefined {
  const { page, snapshot, permission, agentSwitch, home, onNavigate } = args
  const pending = agentSwitchPending(agentSwitch)
  const settable = snapshot.some((descriptor) => descriptor.settable)
  const requested = snapshot.find((descriptor) => descriptor.id === page)
  const shown =
    requested && settable && (!pending || requested === permission) ? requested : undefined
  const hidden = (settable || agentSwitch !== null) && requested !== undefined && !shown
  // Nothing to show at all, or the Agent page after switching went away.
  const stranded =
    (page !== null && !settable && agentSwitch === null) ||
    (page === AGENT_SWITCH_PAGE && agentSwitch === null)
  useEffect(() => {
    if (hidden || stranded) {
      // Home always shows the Agent row; with no Agent row there is nothing to show.
      onNavigate(hidden && agentSwitch !== null ? home : null)
    }
  }, [hidden, stranded, agentSwitch, home, onNavigate])
  return shown
}

export function MobileNativeChatAgentSwitchRow({
  agentSwitch,
  disabled,
  onOpen
}: {
  agentSwitch: MobileNativeChatAgentSwitch
  disabled: boolean
  onOpen: () => void
}): React.JSX.Element {
  const t = useMobileTranslation()
  return (
    <SessionOptionSummaryRow
      label={t('chat.agentSwitch.title', 'Agent')}
      value={mobileAgentSwitchLabel(agentSwitch.selectedAgent)}
      disabled={disabled}
      onPress={onOpen}
    />
  )
}

export function MobileNativeChatAgentSwitchPendingCaption({
  agentSwitch,
  permission
}: {
  agentSwitch: MobileNativeChatAgentSwitch | null
  permission: SessionOptionDescriptor | undefined
}): React.JSX.Element | null {
  const t = useMobileTranslation()
  if (!agentSwitch || !agentSwitchPending(agentSwitch)) {
    return null
  }
  const agent = mobileAgentSwitchLabel(agentSwitch.selectedAgent)
  const dropsFullAccess =
    mobileEffectivePermissionValue(permission) === 'full-access' &&
    !agentSwitchKeepsFullAccess(agentSwitch, permission)
  return (
    <SessionOptionCaption>
      {dropsFullAccess
        ? t(
            'chat.agentSwitch.pendingFullAccess',
            'Switches to {{agent}} on your next message. It starts with its own model and effort, and asks before acting instead of Full access.',
            { agent }
          )
        : t(
            'chat.agentSwitch.pending',
            'Switches to {{agent}} on your next message. It starts with its own model and effort.',
            { agent }
          )}
    </SessionOptionCaption>
  )
}

export function MobileNativeChatAgentSwitchPage(props: {
  agentSwitch: MobileNativeChatAgentSwitch
  disabled: boolean
  onPicked: () => void
}): React.JSX.Element {
  const t = useMobileTranslation()
  return (
    <>
      <MobileNativeChatAgentSwitchList {...props} />
      <SessionOptionCaption>
        {t(
          'chat.agentSwitch.caption',
          'From your next message, the agent you pick takes over and the conversation carries over.'
        )}
      </SessionOptionCaption>
    </>
  )
}

/** The agents this chat can continue on: installed and enabled ones the host runs as a chat for this phone. */
function MobileNativeChatAgentSwitchList({
  agentSwitch,
  disabled,
  onPicked
}: {
  agentSwitch: MobileNativeChatAgentSwitch
  disabled: boolean
  onPicked: () => void
}): React.JSX.Element {
  const t = useMobileTranslation()
  const colors = useMobileColors()
  const gates = useOptionalHostProtocolGates()
  const { loadAgents, chatAgents } = agentSwitch
  useEffect(() => loadAgents(), [loadAgents])
  // The cached lists, without the login-shell refresh an open "+" sheet runs.
  const queryClient = useQueryClient()
  const { detection, settings, target, settingsSignalled } = useMobileAgentLaunchQueries({
    hostId: agentSwitch.hostId,
    client: agentSwitch.client,
    worktreeId: agentSwitch.worktreeId,
    hostCapabilities: gates?.hostCapabilities,
    enabled: agentSwitch.connected
  })
  const detected = detection.data
  // A failed or empty cached detection is read again on each visit, as the "+" sheet does.
  const rereads =
    detection.isError ||
    detected?.kind === 'other-runtime' ||
    (detected?.kind === 'detected' && detected.detectedAgents.length === 0)
  const { refetch } = detection
  // Once per visit: a reread that fails again shows its notice instead of looping.
  const reread = useRef(false)
  useEffect(() => {
    if (agentSwitch.connected && rereads && !reread.current) {
      reread.current = true
      void refetch({ cancelRefetch: false })
    }
  }, [agentSwitch.connected, rereads, refetch])
  // As the "+" sheet: a host that never signals settings changes is reread once per visit, so an
  // agent just disabled there is not offered.
  const settingsReread = useRef(false)
  const { exec } = target
  useEffect(() => {
    if (agentSwitch.connected && !settingsSignalled && !settingsReread.current) {
      settingsReread.current = true
      reloadNewTabSettings(queryClient, agentSwitch.hostId, exec)
    }
  }, [agentSwitch.connected, settingsSignalled, queryClient, agentSwitch.hostId, exec])
  const loadState =
    detected?.kind === 'other-runtime'
      ? 'other-runtime'
      : detected && settings.data
        ? 'loaded'
        : detection.isError || settings.isError
          ? 'error'
          : 'loading'
  const options =
    loadState === 'loaded' && detected?.kind === 'detected'
      ? newTabAgentOptionsFrom(settings.data?.settings, detected.detectedAgents)
      : []
  // Only agents the host confirms it runs as a chat: anything else would refuse every later send.
  const runnable = new Set(chatAgents ?? [])
  const listed = options
    .map((option): string => option.agent)
    .filter((agent) => runnable.has(agent))
  // The running agent and the pending pick always list, so the page shows the pick and can undo it.
  const kept = [agentSwitch.activeAgent, agentSwitch.selectedAgent].filter(
    (a) => !listed.includes(a)
  )
  const rows = [...new Set([...kept, ...listed])]
  const loading =
    agentSwitch.connected &&
    (loadState === 'loading' ||
      (rereads && detection.isFetching) ||
      (loadState === 'loaded' && chatAgents === undefined && !agentSwitch.chatAgentsFailed))
  const notice =
    loadState === 'other-runtime'
      ? t(
          'chat.agentSwitch.otherServer',
          'This workspace runs on another Orca server. Pair that server directly to see its agents.'
        )
      : !agentSwitch.connected
        ? t('chat.agentSwitch.offline', 'Connect to this computer to list its agents.')
        : loadState === 'error' || agentSwitch.chatAgentsFailed
          ? t('chat.agentSwitch.loadFailed', 'Could not list the other agents on this computer.')
          : (detection.isError && !detection.isFetching) ||
              (settings.isError && !settings.isFetching)
            ? t(
                'chat.agentSwitch.stale',
                'Could not refresh the agents on this computer, so this list may be out of date.'
              )
            : !loading && rows.length === 1
              ? t('chat.agentSwitch.noOthers', 'No other agent on this computer can run this chat.')
              : null
  return (
    <>
      <ListGroup>
        {rows.map((agent) => (
          <ListRow
            key={agent}
            title={mobileAgentSwitchLabel(agent)}
            selected={agent === agentSwitch.selectedAgent}
            // Offline only the running agent stays pickable: the list cannot be checked.
            disabled={disabled || (!agentSwitch.connected && agent !== agentSwitch.activeAgent)}
            onPress={() => {
              agentSwitch.pick(agent)
              onPicked()
            }}
          />
        ))}
      </ListGroup>
      {loading ? (
        <View
          accessible
          style={styles.loading}
          accessibilityRole="progressbar"
          accessibilityLabel={t('chat.agentSwitch.loading', 'Loading agents')}
        >
          <ActivityIndicator size="small" color={colors.textSecondary} />
        </View>
      ) : notice ? (
        <SessionOptionCaption>{notice}</SessionOptionCaption>
      ) : null}
    </>
  )
}

const styles = StyleSheet.create({
  loading: { paddingTop: spacing.sm }
})
