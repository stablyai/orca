import { useEffect } from 'react'
import { ActivityIndicator, View } from 'react-native'
import { ListGroup, ListRow } from '../../../../components/list/ListGroup'
import { useMobileTranslation } from '../../../../i18n/use-mobile-translation'
import { useOptionalHostProtocolGates } from '../../../../components/host-connection/host-protocol-gates-context'
import { useMobileNewTabAgentOptions } from '../../../agent-launch/use-mobile-new-tab-agent-options'
import { tuiAgentDisplayName } from '../../../../../../src/shared/agent-launch/catalog/tui-agent-display-names'
import type { RpcClient } from '../../../../transport/rpc/rpc-client-contract'
import { SessionOptionCaption, SessionOptionSummaryRow } from './MobileNativeChatSessionOptionRows'
import { useMobileColors } from '../../../../theme/use-mobile-color-scheme'

/** A structured chat that can continue on another agent from its next send. */
export type MobileNativeChatAgentSwitch = {
  /** The agent the host reports the chat runs. */
  activeAgent: string
  /** The pick the next send carries, or the chat's own agent. */
  selectedAgent: string
  pick: (agent: string) => void
  /** Agents the host runs as a chat for this phone; undefined until read. */
  chatAgents: readonly string[] | undefined
  loadAgents: () => void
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
  return agentSwitch && agentSwitchPending(agentSwitch)
    ? mobileAgentSwitchLabel(agentSwitch.selectedAgent)
    : primary
}

/** Leaves the Agent page if switching goes away while it is open, as a vanished option page does. */
export function useAgentSwitchPageGuard(
  page: string | null,
  agentSwitch: MobileNativeChatAgentSwitch | null,
  onNavigate: (page: string | null) => void
): void {
  const stranded = page === AGENT_SWITCH_PAGE && agentSwitch === null
  useEffect(() => {
    if (stranded) {
      onNavigate(null)
    }
  }, [stranded, onNavigate])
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
  agentSwitch
}: {
  agentSwitch: MobileNativeChatAgentSwitch | null
}): React.JSX.Element | null {
  const t = useMobileTranslation()
  if (!agentSwitch || !agentSwitchPending(agentSwitch)) {
    return null
  }
  return (
    <SessionOptionCaption>
      {t(
        'chat.agentSwitch.pending',
        'Switches to {{agent}} on your next message. It starts with its own model and effort.',
        { agent: mobileAgentSwitchLabel(agentSwitch.selectedAgent) }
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
  // Prefetch reads the cached list without the login-shell refresh an open "+" sheet runs.
  const { loadState, options } = useMobileNewTabAgentOptions({
    client: agentSwitch.client,
    connState: agentSwitch.connected ? 'connected' : 'disconnected',
    hostId: agentSwitch.hostId,
    hostCapabilities: gates?.hostCapabilities,
    worktreeId: agentSwitch.worktreeId,
    open: false,
    prefetch: true
  })
  // Only agents the host confirms it runs as a chat: anything else would refuse every later send.
  const runnable = new Set(chatAgents ?? [])
  const listed = options
    .map((option): string => option.agent)
    .filter((agent) => runnable.has(agent))
  // The running agent always lists, so the pick can return to it.
  const rows = listed.includes(agentSwitch.activeAgent)
    ? listed
    : [agentSwitch.activeAgent, ...listed]
  const loading = agentSwitch.connected && (loadState === 'loading' || chatAgents === undefined)
  const notice =
    loadState === 'other-runtime'
      ? t(
          'chat.agentSwitch.otherServer',
          'This workspace runs on another Orca server. Pair that server directly to see its agents.'
        )
      : !agentSwitch.connected
        ? t('chat.agentSwitch.offline', 'Connect to this computer to list its agents.')
        : loadState === 'error'
          ? t('chat.agentSwitch.loadFailed', 'Could not list the other agents on this computer.')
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
            disabled={disabled}
            onPress={() => {
              agentSwitch.pick(agent)
              onPicked()
            }}
          />
        ))}
      </ListGroup>
      {loading ? (
        <View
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
