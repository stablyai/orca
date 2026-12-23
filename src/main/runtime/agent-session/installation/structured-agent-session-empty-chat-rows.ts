import type { AgentSessionExecutionLocation } from '../../../../shared/agent-session/lifecycle/agent-session-record'
import type { AgentSessionStatusSummary } from '../../../../shared/agent-session/agent-session-wire'
import { agentSessionStatusSleptAt } from '../../../../shared/agent-session/view/agent-session-status-slept-at'
import type { StructuredAgentSessionHost } from '../../../native-chat/agent-session-wire/host/structured-agent-session-host'
import { isOwnerFiled } from '../../terminal/records/pty-audience'
import type { StructuredAgentSessionRuntimeDeps } from './structured-agent-session-runtime-contract'

/** Empty tabs have no activity row. A visibility commit and its status can arrive in either order. */
export function watchEmptyChatRows(
  host: StructuredAgentSessionHost,
  { onSessionTabsChanged, botWorkspaceCheck }: StructuredAgentSessionRuntimeDeps
) {
  if (!onSessionTabsChanged) {
    return
  }
  const { store, isBotHome } = host.deps
  const visible = new Map<string, AgentSessionExecutionLocation | null>()
  type IsBot = (location: AgentSessionExecutionLocation) => boolean
  let batch: { isBot: IsBot; changed: boolean } | undefined
  function update(id: string, summary?: AgentSessionStatusSummary) {
    const previous = visible.get(id)
    const shown =
      summary && store.isSessionTabVisible(id)
        ? (store.selectWritableRecord(id).record?.location ?? null)
        : null
    if (!summary) {
      visible.delete(id)
    } else if (previous !== shown) {
      visible.set(id, shown)
    }
    // Restoring saved tabs can publish thousands of statuses in one group.
    if (
      batch?.changed ||
      (shown?.workspaceId === previous?.workspaceId &&
        shown?.executionHostId === previous?.executionHostId)
    ) {
      return
    }
    if (!batch) {
      const isBot: IsBot =
        botWorkspaceCheck?.() ?? ((location) => !!isBotHome?.(location.workspaceId))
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
    if (
      summary.status === null &&
      agentSessionStatusSleptAt(summary) === null &&
      isOwnerFiled(summary.workspaceId)
    ) {
      update(summary.sessionId, summary)
    } else if (visible.has(summary.sessionId)) {
      update(summary.sessionId)
    }
  }
  const stopStatus = host.subscribeStatus({
    id: 'host-empty-chat-rows',
    skipNames: true,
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
    stopTabs()
    stopStatus()
  }
}
