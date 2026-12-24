import type { AgentSessionExecutionLocation as Location } from '../../../../shared/agent-session/lifecycle/agent-session-record'
import type { AgentSessionStatusSummary } from '../../../../shared/agent-session/agent-session-wire'
import { agentSessionStatusSleptAt } from '../../../../shared/agent-session/view/agent-session-status-slept-at'
import type { StructuredAgentSessionHost as Host } from '../../../native-chat/agent-session-wire/host/structured-agent-session-host'
import { isOwnerFiled } from '../../terminal/records/pty-audience'
import type { StructuredAgentSessionRuntimeDeps } from './structured-agent-session-runtime-contract'

export const emptyChatTabs = new WeakMap<Host, ReadonlyMap<string, Location | null>>()

/** Empty tabs have no activity row. A visibility commit and its status can arrive in either order. */
export function watchEmptyChatRows(
  host: Host,
  { onSessionTabsChanged, botWorkspaceCheck }: StructuredAgentSessionRuntimeDeps
) {
  if (!onSessionTabsChanged) {
    return
  }
  const { store, isBotHome } = host.deps
  const visible = new Map<string, Location | null>()
  emptyChatTabs.set(host, visible)
  let batch: { isBot: (tab: Location) => boolean; changed: boolean } | undefined
  function update(id: string, summary?: AgentSessionStatusSummary) {
    const previous = visible.get(id)
    const shown =
      summary && store.isSessionTabVisible(id) ? (store.recordLocation(id) ?? null) : null
    if (!summary) {
      visible.delete(id)
    } else if (previous !== shown) {
      visible.set(id, shown)
    }
    if (
      batch?.changed ||
      (shown?.workspaceId === previous?.workspaceId &&
        shown?.executionHostId === previous?.executionHostId)
    ) {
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
  function observe(summary: AgentSessionStatusSummary) {
    const empty =
      summary.status === null &&
      agentSessionStatusSleptAt(summary) === null &&
      isOwnerFiled(summary.workspaceId)
    if (empty || visible.has(summary.sessionId)) {
      update(summary.sessionId, empty ? summary : undefined)
    }
  }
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
  const stopTabs = store.onRecordsChanged((_, tabsChanged) => {
    if (tabsChanged) {
      for (const [id, location] of visible) {
        if (store.isSessionTabVisible(id) !== Boolean(location)) {
          update(id, host.readStatusSummary(id))
        }
      }
    }
  })
  return () => {
    batch = undefined
    emptyChatTabs.delete(host)
    stopTabs()
    stopStatus()
  }
}
