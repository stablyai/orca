import type { AcceptedAgentStatuses } from '@/store/slices/agent-status/status-ownership/accepted-agent-statuses'
import { resolveTabHookAgents } from './tab-agent'
import { resolveTabAgentFromSignalSnapshot } from '../../../../../shared/agent-status/identity/tab-agent-from-signals'
import {
  foregroundProcessAgent,
  reattachLaunchRecordAgent,
  type PaneForegroundAgentEntry
} from '@/store/slices/agent-status/pane-authority/pane-foreground-agent'
import type { SleepingAgentSessionRecord } from '../../../../../shared/agent-session/lifecycle/agent-session-resume'
import type { TerminalLayoutSnapshot } from '../../../../../shared/workspace-layout/terminal-tab-types'
import type { TerminalAgent } from '../../../../../shared/agent-status/identity/terminal-agent'
import type { TuiAgent } from '../../../../../shared/agent-launch/catalog/tui-agent'

export type OpenTabOccupantAgentInput = {
  tabId: string
  /** Use the resolved tab-strip label, not a terminal record that may retain stale Terminal N while unified OSC text is current. */
  title?: string
  defaultTitle?: string
  launchAgent?: TuiAgent
  layout?: TerminalLayoutSnapshot
  agentStatusByPaneKey: AcceptedAgentStatuses
  sleepingAgentSessionsByPaneKey: Record<string, SleepingAgentSessionRecord>
  paneForegroundAgentByPaneKey?: Record<string, PaneForegroundAgentEntry>
}

/** Reuse tab-strip identity with the same hook/sibling/sleeping/process evidence as useTabAgent. */
export function resolveOpenTabOccupantAgent({
  tabId,
  title,
  defaultTitle,
  launchAgent,
  layout,
  agentStatusByPaneKey,
  sleepingAgentSessionsByPaneKey,
  paneForegroundAgentByPaneKey
}: OpenTabOccupantAgentInput): TerminalAgent | null {
  const {
    focusedPaneKey,
    focused: hookAgent,
    sibling: siblingHookAgent,
    focusedCompleted: focusedCompletedHookAgent,
    siblingCompleted: siblingCompletedHookAgent
  } = resolveTabHookAgents(agentStatusByPaneKey, layout, tabId)
  const foreground = focusedPaneKey ? paneForegroundAgentByPaneKey?.[focusedPaneKey] : undefined
  const processAgent = foregroundProcessAgent(foreground)
  const reattachLaunchAgent = reattachLaunchRecordAgent(foreground)
  const sleepingSessionAgent = focusedPaneKey
    ? (sleepingAgentSessionsByPaneKey[focusedPaneKey]?.agent ?? null)
    : null
  return resolveTabAgentFromSignalSnapshot({
    title: title?.trim() || '',
    defaultTitle,
    hookAgent,
    siblingHookAgent,
    focusedCompletedHookAgent,
    siblingCompletedHookAgent,
    processAgent,
    reattachLaunchAgent,
    sleepingSessionAgent,
    launchAgent
  })
}
