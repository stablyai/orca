import { ActivityIndicator, View } from 'react-native'
import { ListGroup, ListRow } from '../../../../components/list/ListGroup'
import { useMobileTranslation } from '../../../../i18n/use-mobile-translation'
import { useOptionalHostProtocolGates } from '../../../../components/host-connection/host-protocol-gates-context'
import { useMobileNewTabAgentOptions } from '../../../agent-launch/use-mobile-new-tab-agent-options'
import { tuiAgentDisplayName } from '../../../../../../src/shared/agent-launch/catalog/tui-agent-display-names'
import type { RpcClient } from '../../../../transport/rpc/rpc-client-contract'
import type { ConnectionState } from '../../../../transport/connection/connection-state'
import { SessionOptionCaption, SessionOptionSummaryRow } from './MobileNativeChatSessionOptionRows'
import { useMobileColors } from '../../../../theme/use-mobile-color-scheme'

/** A structured chat that can continue on another agent from its next send. */
export type MobileNativeChatAgentSwitch = {
  activeAgent: string
  /** The pick the next send carries, or the chat's own agent. */
  selectedAgent: string
  pick: (agent: string) => void
  client: RpcClient | null
  connState: ConnectionState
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
      {t('chat.agentSwitch.pending', 'Switches to {{agent}} on your next message.', {
        agent: mobileAgentSwitchLabel(agentSwitch.selectedAgent)
      })}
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
          'The chat keeps its history and continues on the agent you pick from your next message.'
        )}
      </SessionOptionCaption>
    </>
  )
}

/** The agents this chat can continue on: the host's chat-capable installs, read as the "+" sheet reads them. */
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
  const { loadState, options } = useMobileNewTabAgentOptions({
    client: agentSwitch.client,
    connState: agentSwitch.connState,
    hostId: agentSwitch.hostId,
    hostCapabilities: gates?.hostCapabilities,
    worktreeId: agentSwitch.worktreeId,
    open: true,
    prefetch: false
  })
  const chatAgents = options.filter((option) => !option.cliOnly)
  // The running agent always lists, so the pick can return to it.
  const rows = chatAgents.some((option) => option.agent === agentSwitch.activeAgent)
    ? chatAgents.map((option) => option.agent)
    : [agentSwitch.activeAgent, ...chatAgents.map((option) => option.agent)]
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
      {loadState === 'loading' ? (
        <View
          accessibilityRole="progressbar"
          accessibilityLabel={t('chat.agentSwitch.loading', 'Loading agents')}
        >
          <ActivityIndicator size="small" color={colors.textSecondary} />
        </View>
      ) : loadState === 'error' || loadState === 'other-runtime' ? (
        <SessionOptionCaption>
          {t('chat.agentSwitch.loadFailed', 'Could not list the other agents on this computer.')}
        </SessionOptionCaption>
      ) : null}
    </>
  )
}
