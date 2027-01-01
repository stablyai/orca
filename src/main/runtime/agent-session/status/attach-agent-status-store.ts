import { watchHookRowsForCrews } from '../../orchestration/crew/crew-changes'
import type { RuntimeParts } from '../../parts/runtime-part-list'
import { hookRowWorkspace } from '../../session-tabs/person/hook-row-workspace'
import type { AgentStatusStoreView } from '../../sidebar-inputs/workspace-facts/workspace-activity-facts-producer'
import { toAgentStatusIpcPayload } from '../../../agent-hooks/server/rows/status-ipc-payload'
import { isOwnerFiled } from '../../terminal/records/pty-audience'

type StatusReaders = Pick<
  RuntimeParts,
  | 'orchestration'
  | 'records'
  | 'events'
  | 'agents'
  | 'bots'
  | 'tabs'
  | 'sidebar'
  | 'input'
  | 'usageLimits'
  | 'threads'
>

/** Feeds the hook status rows to every part that reads them; returns the detach. */
export function attachAgentStatusStore(
  parts: StatusReaders,
  store: AgentStatusStoreView
): () => void {
  const { orchestration, records, events, agents, bots, tabs, sidebar, input } = parts
  const { crewChanges, crewStatusFreshness } = orchestration
  // The sidebar subscribes first, so the statuses present at attach reach it as seeds.
  const detachSidebar = sidebar.sidebarFacts?.attachAgentStatusStore(store)
  // Attach connector watches at hook-store startup, before any connector call.
  bots.externalConversations.current()
  // Before any row is read: each is filed under its terminal's workspace as it arrives.
  store.setHookRowWorkspace?.((row) =>
    hookRowWorkspace(row, records.getPtyRecordForPaneKey(row.paneKey), () => bots.records.list())
  )
  const detachTransitions = agents.agentTransitions.attach(store)
  const detachCrew = watchHookRowsForCrews(store, crewChanges, crewStatusFreshness)
  crewChanges.notify(new Set(['status', 'names']))
  // The owner's paired devices hear of the owner's rows alone.
  const detachRows = store.subscribeStatusRowMutations(({ before, after }) => {
    if ([before, after].some((row) => row && isOwnerFiled(row.worktreeId))) {
      events.worktreeRowsChanges?.changed()
    }
  })
  const subscribe = store.subscribeEnrichedStatus?.bind(store)
  const detachHookStatus = subscribe && [
    subscribe((event) => {
      const row = toAgentStatusIpcPayload(event)
      tabs.agentTabTitles.noteStatus(row, event.sessionCleared === true)
      parts.threads.agentRowChanged(row)
      if (parts.usageLimits.terminalUsageLimit.hasPendingClaude) {
        parts.usageLimits.terminalUsageLimit.observeClaudeStop(event.hookEventName, row)
      }
    }),
    subscribe((row) => input.settleHookTurnStart(row))
  ]
  const detachEnds = store.subscribeStatusRowEnds?.((row) => parts.threads.agentEnded(row))
  return () => {
    detachCrew()
    detachRows()
    detachEnds?.()
    crewChanges.notify(new Set(['status', 'names']))
    detachHookStatus?.forEach((detach) => detach())
    detachTransitions()
    store.setHookRowWorkspace?.(null)
    detachSidebar?.()
  }
}
