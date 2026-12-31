import { customAcpAgentIcon } from '#shared/acp/custom-acp-agent-icon'
import { toRuntimeExecutionHostId } from '#shared/execution-host/execution-host'
import { isWebTerminalSurfaceTabId } from '#shared/workspace-layout/terminal-surface-id'
import { useAgentMenuLaunchFacts } from '@/lib/agent-session/launch/routing/agent-menu-launch-facts'
import { useHostAgentMenuSettings } from '@/runtime/agent-launch-settings/use-host-agent-launch-preferences'
import { getRemoteRuntimePtyEnvironmentId } from '@/runtime/hosted-terminals/identity/remote-runtime-pty-owner'
import { useMirroredCustomCliAgentId } from '@/runtime/web-session-tabs-sync/terminal-handles/mirrored-terminal-tab-index'
import { CustomCliIcon, useCustomCliLaunchIdentity } from '@/components/agent/icons/CustomCliIcon'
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
  const custom = useCustomCliLaunchIdentity(
    processShellForeground || isWebTerminalSurfaceTabId(props.tab.id) ? null : focusedPaneKey,
    agent
  )
  // A mirror may be drawn by layout frames. Only the live handle identifies both the command and its host.
  const id = useMirroredCustomCliAgentId(ptyId)
  const environmentId = id && ptyId ? getRemoteRuntimePtyEnvironmentId(ptyId) : null
  if (id && environmentId && !props.identityIcon) {
    return <PairedSortableTab {...props} agent={agent} id={id} environmentId={environmentId} />
  }
  if (!custom || props.identityIcon) {
    return <SortableTab {...props} agent={agent} />
  }
  return (
    <SortableTab
      {...props}
      agent={agent}
      identityIcon={<CustomCliIcon {...custom} />}
      identityDetail={custom.displayName}
    />
  )
}

function PairedSortableTab({
  id,
  environmentId,
  ...props
}: TerminalSortableTabProps & {
  agent: ReturnType<typeof useTabAgentIdentity>['agent']
  id: string
  environmentId: string
}): React.JSX.Element {
  const facts = useAgentMenuLaunchFacts({
    kind: 'floating',
    executionHostId: toRuntimeExecutionHostId(environmentId)
  })
  const { settings } = useHostAgentMenuSettings(facts, null, true, false)
  const config = settings?.customCliAgents?.find((candidate) => candidate.id === id)
  return (
    <SortableTab
      {...props}
      identityIcon={
        config ? (
          <CustomCliIcon agent={id} displayName={config.name} icon={customAcpAgentIcon(config)} />
        ) : undefined
      }
      identityDetail={props.identityDetail ?? config?.name}
    />
  )
}
