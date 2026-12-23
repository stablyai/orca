import type { OtherWindowTabOverview } from '../../../../../../shared/window-ownership/window-ownership-contracts'
import type { Tab } from '../../../../../../shared/workspace-layout/tab-groups/tab-types'
import type {
  TerminalLayoutSnapshot,
  TerminalTab
} from '../../../../../../shared/workspace-layout/terminal-tab-types'
import type { AppState } from '@/store/types'
import type { AcceptedAgentStatuses } from '@/store/slices/agent-status/status-ownership/accepted-agent-statuses'
import type { SleepingAgentSessionRecord } from '../../../../../../shared/agent-session/lifecycle/agent-session-resume'
import { resolveOriginalPaneTarget } from '@/components/right-sidebar/ai-vault/session-actions/ai-vault-original-pane'

export type TerminalSessionLookupState = {
  readonly tabsByWorktree: Readonly<Record<string, TerminalTab[]>>
  readonly terminalLayoutsByTabId: Readonly<Record<string, TerminalLayoutSnapshot>>
  readonly agentStatusByPaneKey: AcceptedAgentStatuses
  readonly agentConversationsByPaneKey: AppState['agentConversationsByPaneKey']
  readonly sleepingAgentSessionsByPaneKey: Readonly<Record<string, SleepingAgentSessionRecord>>
}

export function asOriginalPaneState(lookup: TerminalSessionLookupState) {
  return {
    tabsByWorktree: lookup.tabsByWorktree as Record<string, TerminalTab[]>,
    terminalLayoutsByTabId: lookup.terminalLayoutsByTabId as Record<string, TerminalLayoutSnapshot>,
    agentStatusByPaneKey: lookup.agentStatusByPaneKey,
    agentConversationsByPaneKey: lookup.agentConversationsByPaneKey,
    sleepingAgentSessionsByPaneKey: lookup.sleepingAgentSessionsByPaneKey as Record<
      string,
      SleepingAgentSessionRecord
    >
  }
}

/**
 * Collect every currently open session ID (lowercase) across unfiltered store state and
 * cross-window overviews so history deduplication never drifts from open tabs or double-resumes.
 */
export function collectAllOpenSessionIds(args: {
  unifiedTabsByWorktree: Readonly<Record<string, readonly Tab[]>>
  lookup: TerminalSessionLookupState
  otherWindowOverview: readonly OtherWindowTabOverview[] | null
}): ReadonlySet<string> {
  const ids = new Set<string>()
  const add = (value: string | null | undefined) => {
    const trimmed = value?.trim()
    if (trimmed) {
      ids.add(trimmed.toLowerCase())
    }
  }

  for (const tabs of Object.values(args.unifiedTabsByWorktree)) {
    for (const tab of tabs) {
      if (tab.contentType === 'agent-session') {
        add(tab.entityId)
      }
    }
  }

  for (const entry of args.otherWindowOverview ?? []) {
    if (entry.contentType === 'agent-session') {
      add(entry.entityId)
    }
  }

  const paneState = asOriginalPaneState(args.lookup)

  for (const [paneKey, status] of args.lookup.agentStatusByPaneKey.entries()) {
    if (
      (status.providerSession?.id || status.orcaSessionId) &&
      resolveOriginalPaneTarget({
        state: paneState,
        paneKey,
        worktreeIdHint: status.worktreeId ?? undefined
      })
    ) {
      add(status.providerSession?.id)
      add(status.orcaSessionId)
    }
  }

  for (const [paneKey, conversation] of Object.entries(args.lookup.agentConversationsByPaneKey)) {
    if (
      conversation.providerSession?.id &&
      resolveOriginalPaneTarget({ state: paneState, paneKey })
    ) {
      add(conversation.providerSession.id)
    }
  }

  for (const [paneKey, sleeping] of Object.entries(args.lookup.sleepingAgentSessionsByPaneKey)) {
    if (
      sleeping.providerSession?.id &&
      resolveOriginalPaneTarget({
        state: paneState,
        paneKey,
        worktreeIdHint: sleeping.worktreeId ?? undefined
      })
    ) {
      add(sleeping.providerSession.id)
    }
  }

  return ids
}
