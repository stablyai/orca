import { customAcpAgentIcon } from '#shared/acp/custom-acp-agent-icon'
import type { CustomCliAgentRowInput } from '#shared/agent-launch/picker/agent-launch-picker-rows'
import { toRuntimeExecutionHostId } from '#shared/execution-host/execution-host'
import { isWebTerminalSurfaceTabId } from '#shared/workspace-layout/terminal-surface-id'
import { useAgentMenuLaunchFacts } from '@/lib/agent-session/launch/routing/agent-menu-launch-facts'
import { useHostAgentMenuSettings } from '@/runtime/agent-launch-settings/use-host-agent-launch-preferences'
import { getRemoteRuntimePtyEnvironmentId } from '@/runtime/hosted-terminals/identity/remote-runtime-pty-owner'
import { ShellIcon } from '../../terminal/shells/ShellIcon'
import { AgentIcon } from '@/components/agent/icons/AgentIcon'
import { AgentLetterIcon } from '@/components/agent/icons/agent-icon-glyphs'
import { useAppStoreEntry } from '@/store/use-app-store-keys'
import { useTabAgentIdentity } from '@/lib/agent-session/tab-identity/use-tab-agent'
import SortableTab from './SortableTab'
import type { SortableTabProps } from './sortable-tab-props'
import type { TerminalTab } from '#shared/workspace-layout/terminal-tab-types'

type TerminalSortableTabProps = Omit<SortableTabProps, 'tab' | 'agent'> & { tab: TerminalTab }

/** A terminal pane can change agents, so its identity is inferred from live pane signals. */
export default function TerminalSortableTab(props: TerminalSortableTabProps): React.JSX.Element {
  const signalTab =
    props.signalTitle !== undefined && props.signalTitle !== props.tab.title
      ? { ...props.tab, title: props.signalTitle }
      : props.tab
  const { agent, focusedPaneKey, processShellForeground, ptyId } = useTabAgentIdentity(signalTab)
  const custom = useAppStoreEntry(
    'agentLaunchConfigByPaneKey',
    processShellForeground || isWebTerminalSurfaceTabId(props.tab.id) ? null : focusedPaneKey,
    (entry) => entry?.identity.customCliAgent
  )
  // A mirror has a new tab id. Only the live handle identifies both the command and its host.
  const id = ptyId && props.tab.customCliAgentIdByPty?.[ptyId]
  const environmentId = id && getRemoteRuntimePtyEnvironmentId(ptyId)
  if (id && environmentId && !props.identityIcon) {
    return (
      <SortableTab
        {...props}
        agent={agent}
        identityIcon={
          <PairedCliIcon id={id} environmentId={environmentId} shell={props.tab.shellOverride} />
        }
      />
    )
  }
  if (!custom || props.identityIcon || (agent && agent !== custom.agent)) {
    return <SortableTab {...props} agent={agent} />
  }
  return <SortableTab {...props} agent={agent} identityIcon={<CustomCliIcon {...custom} />} />
}

function PairedCliIcon({
  id,
  environmentId,
  shell
}: {
  id: string
  environmentId: string
  shell: TerminalTab['shellOverride']
}) {
  const facts = useAgentMenuLaunchFacts({
    kind: 'floating',
    executionHostId: toRuntimeExecutionHostId(environmentId)
  })
  const { settings } = useHostAgentMenuSettings(facts, null, true, false)
  const config = settings?.customCliAgents?.find((candidate) => candidate.id === id)
  return config ? (
    <CustomCliIcon agent={id} displayName={config.name} icon={customAcpAgentIcon(config)} />
  ) : (
    <ShellIcon shell={shell} size={12} />
  )
}

function CustomCliIcon(custom: CustomCliAgentRowInput) {
  // A missing logo must not fall through to a desktop agent with the same ID.
  const label = custom.displayName || custom.agent
  return custom.icon ? (
    <AgentIcon agent={custom.agent} label={label} icon={custom.icon} size={12} />
  ) : (
    <AgentLetterIcon letter={(Array.from(label)[0] ?? '?').toUpperCase()} size={12} />
  )
}
