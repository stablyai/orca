import type React from 'react'
import { AgentIcon } from '@/components/agent/icons/AgentIcon'
import { useTerminalTabActivity } from '@/components/tab-bar/terminal-tabs/use-terminal-tab-activity'
import { useTabAgent } from '@/lib/agent-session/tab-identity/use-tab-agent'
import { useAppStoreEntry } from '@/store/use-app-store-keys'
import type { WorktreeStatus } from '../../../../shared/worktree/row-display/worktree-status-rollup'
import type { TerminalTab } from '../../../../shared/workspace-layout/terminal-tab-types'
import type { QuiboStandingSession } from './quibo-standing-sessions'

type Look = { icon: (size: number) => React.JSX.Element; status: WorktreeStatus }

function KnownTab({
  tab,
  children
}: {
  tab: TerminalTab
  children: (look: Look) => React.ReactNode
}): React.ReactNode {
  const agent = useTabAgent(tab)
  const { activityStatus } = useTerminalTabActivity(tab)
  return children({
    icon: (size) => <AgentIcon agent={agent} size={size} />,
    status: activityStatus
  })
}

/** What the standing agent's own tab says; other terminals of its workspace do not count. */
export function QuiboStandingSessionLook({
  agent,
  children
}: {
  agent: QuiboStandingSession
  children: (look: Look) => React.ReactNode
}): React.ReactNode {
  const tab = useAppStoreEntry('tabsByWorktree', agent.session.id)?.find(
    ({ id }) => id === agent.tabId
  )
  return tab ? <KnownTab tab={tab}>{children}</KnownTab> : null
}
