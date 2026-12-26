import type { AgentSessionExecutionLocation as Location } from '../../../../shared/agent-session/lifecycle/agent-session-record'
import type { AgentSessionStatusSummary } from '../../../../shared/agent-session/agent-session-wire'
import { agentSessionStatusSleptAt } from '../../../../shared/agent-session/view/agent-session-status-slept-at'
import type { StructuredAgentSessionHost as Host } from '../../../native-chat/agent-session-wire/host/structured-agent-session-host'
import { isOwnerFiled } from '../../terminal/records/pty-audience'
import type { StructuredAgentSessionRuntimeDeps } from './structured-agent-session-runtime-contract'

export const emptyChatTabs = new WeakMap<Host, ReadonlyMap<string, Location>>()

/** Empty tabs have no activity row. A visibility commit and its status can arrive in either order. */
export function watchEmptyChatRows(
  host: Host,
  { onSessionTabsChanged, botWorkspaceCheck }: StructuredAgentSessionRuntimeDeps
) {
  if (!onSessionTabsChanged) {
    return
  }
  const { store, isBotHome } = host.deps
  const visible = new Map<string, Location & { agent: string }>()
  emptyChatTabs.set(host, visible)
  let batch: { isBot: (tab: Location) => boolean; changed: boolean } | undefined
  function update(id: string, summary?: AgentSessionStatusSummary) {
    const previous = visible.get(id)
    const shown =
      summary?.status === null &&
      agentSessionStatusSleptAt(summary) === null &&
      isOwnerFiled(summary.workspaceId) &&
      store.isSessionTabVisible(id)
        ? store.selectWritableRecord(id).record?.location
        : undefined
    if (shown && summary) {
      if (
        shown.workspaceId === previous?.workspaceId &&
        shown.executionHostId === previous.executionHostId &&
        previous.agent === summary.agent
      ) {
        return
      }
      visible.set(id, { ...shown, agent: summary.agent })
    } else if (!visible.delete(id)) {
      return
    }
    if (batch?.changed) {
      return
    }
    if (!batch) {
      const isBot = botWorkspaceCheck?.() ?? ((tab: Location) => !!isBotHome?.(tab.workspaceId))
      batch = { isBot, changed: false }
      queueMicrotask(() => {
        const notify = batch?.changed
        batch = undefined
        if (notify) {
          onSessionTabsChanged?.()
        }
      })
    }
    if ((shown && !batch.isBot(shown)) || (previous && !batch.isBot(previous))) {
      batch.changed = true
    }
  }
  const observe = (summary: AgentSessionStatusSummary) => update(summary.sessionId, summary)
  const stopStatus = host.subscribeStatus({
    id: 'host-empty-chat-rows',
    rowsOnly: true,
    emit(event) {
      if (event.type === 'status') {
        observe(event.session)
      } else if (event.type === 'snapshot') {
        event.sessions.forEach(observe)
      } else if (event.type === 'removed') {
        event.sessionIds.forEach((id) => update(id))
      }
    }
  })
  const refresh = (id: string) => update(id, host.readStatusSummary(id))
  const stopTabs = host.tabs.onVisibilityChanged(refresh)
  const stopRecords = store.onRecordsChanged((ids, tabsChanged) => {
    if (tabsChanged) {
      ids.forEach(refresh)
    }
  })
  return () => {
    batch = undefined
    emptyChatTabs.delete(host)
    stopRecords()
    stopTabs()
    stopStatus()
  }
}
