import type { SessionTabListsPart } from '../../runtime/session-tabs/publication/session-tab-lists-part'
import type { AgentHookServer } from '../server/agent-hook-server'

type StatusRowIdentity = { paneKey: string; worktreeId?: string; terminalHandle?: string }

type SessionTabsRepublisher = Pick<
  SessionTabListsPart,
  'getStatusTabList' | 'scheduleSessionTabListAgentStatusHeartbeat' | 'touchSessionTabList'
>

type StatusStore = Pick<AgentHookServer, 'subscribeStatusFreshness' | 'subscribeStatusRowMutations'>

function sameStatusRowIdentity(a: StatusRowIdentity, b: StatusRowIdentity): boolean {
  return (
    a.paneKey === b.paneKey &&
    a.worktreeId === b.worktreeId &&
    a.terminalHandle === b.terminalHandle
  )
}

/** Status-only changes need session.tabs republishing even without PTY activity, in the list the
 *  row's chat or terminal is in (`getStatusTabList`); a row no record places reaches no list. */
export function installHookStatusSessionTabsRepublish(
  statusStore: StatusStore,
  getTabs: () => SessionTabsRepublisher | null | undefined
): () => void {
  const unsubscribeMutations = statusStore.subscribeStatusRowMutations((mutation) => {
    const tabs = getTabs()
    if (!tabs) {
      return
    }
    const { before, after } = mutation
    if (!before && !after) {
      return
    }
    if (!before || !after || sameStatusRowIdentity(before, after)) {
      const identity = after ?? before
      if (!identity) {
        return
      }
      const list = tabs.getStatusTabList(identity)
      if (list) {
        tabs.touchSessionTabList(list, { statusPaneKeys: [identity.paneKey] })
      }
      return
    }
    const beforeList = tabs.getStatusTabList(before)
    const afterList = tabs.getStatusTabList(after)
    if (
      beforeList &&
      afterList &&
      beforeList.holder === afterList.holder &&
      beforeList.workspaceId === afterList.workspaceId
    ) {
      tabs.touchSessionTabList(beforeList, { statusPaneKeys: [before.paneKey, after.paneKey] })
      return
    }
    if (beforeList) {
      tabs.touchSessionTabList(beforeList, { statusPaneKeys: [before.paneKey] })
    }
    if (afterList) {
      tabs.touchSessionTabList(afterList, { statusPaneKeys: [after.paneKey] })
    }
  })
  const unsubscribeFreshness = statusStore.subscribeStatusFreshness((status) => {
    const tabs = getTabs()
    const list = tabs?.getStatusTabList(status)
    if (!tabs || !list) {
      return
    }
    if (status.evidenceRenewed) {
      // The heartbeat skips a workspace another pane just refreshed, which would lose this renewal.
      tabs.touchSessionTabList(list, { statusPaneKeys: [status.paneKey] })
    } else {
      tabs.scheduleSessionTabListAgentStatusHeartbeat(list, status.paneKey)
    }
  })
  return () => {
    unsubscribeMutations()
    unsubscribeFreshness()
  }
}
