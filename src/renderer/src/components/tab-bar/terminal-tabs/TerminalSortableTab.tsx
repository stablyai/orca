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
  const { agent, focusedPaneKey, processShellForeground } = useTabAgentIdentity(signalTab)
  const custom = useAppStoreEntry(
    'agentLaunchConfigByPaneKey',
    processShellForeground ? null : focusedPaneKey,
    (entry) => entry?.identity.customCliAgent
  )
  if (!custom || props.identityIcon || (agent && agent !== custom.agent)) {
    return <SortableTab {...props} agent={agent} />
  }
  // A missing logo must not fall through to a desktop agent with the same ID.
  const label = custom.displayName || custom.agent
  const icon = custom.icon ? (
    <AgentIcon agent={custom.agent} label={label} icon={custom.icon} size={12} />
  ) : (
    <AgentLetterIcon letter={(Array.from(label)[0] ?? '?').toUpperCase()} size={12} />
  )
  return <SortableTab {...props} agent={agent} identityIcon={icon} />
}
