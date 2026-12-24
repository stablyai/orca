import { useTabAgent } from '@/lib/agent-session/tab-identity/use-tab-agent'
import { useAppStoreEntry } from '@/store/use-app-store-keys'
import { ClaudeTerminalAccountIcon } from '@/components/provider-accounts/ClaudeTerminalAccount'
import { makePaneKey } from '../../../../../shared/workspace-layout/stable-pane-id'
import SortableTab from './SortableTab'
import type { SortableTabProps } from './sortable-tab-props'
import type { TerminalTab } from '../../../../../shared/workspace-layout/terminal-tab-types'

type TerminalSortableTabProps = Omit<SortableTabProps, 'tab' | 'agent'> & { tab: TerminalTab }

/** A terminal pane can change agents, so its identity is inferred from live pane signals. */
export default function TerminalSortableTab(props: TerminalSortableTabProps): React.JSX.Element {
  const signalTab =
    props.signalTitle !== undefined && props.signalTitle !== props.tab.title
      ? { ...props.tab, title: props.signalTitle }
      : props.tab
  const agent = useTabAgent(signalTab)
  const leafId = useAppStoreEntry(
    'terminalLayoutsByTabId',
    props.tab.id,
    (layout) => layout?.activeLeafId
  )
  return (
    <SortableTab
      {...props}
      agent={agent}
      identityIcon={
        agent === 'claude' && leafId ? (
          <ClaudeTerminalAccountIcon paneKey={makePaneKey(props.tab.id, leafId)} />
        ) : undefined
      }
    />
  )
}
