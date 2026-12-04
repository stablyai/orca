import type { TabListRef } from '../../bots/team-share/teammate-rules'
import type { AgentHookServer } from '../server/agent-hook-server'

type StatusRowIdentity = { paneKey: string; worktreeId?: string; terminalHandle?: string }

type SessionTabsRepublisher = {
  getStatusTabList(identity: StatusRowIdentity): TabListRef | null
  scheduleSessionTabListAgentStatusHeartbeat(list: TabListRef, paneKey?: string): void
  touchSessionTabList(list: TabListRef, options?: { statusPaneKeys?: readonly string[] }): void
}

type StatusStore = Pick<AgentHookServer, 'subscribeStatusFreshness' | 'subscribeStatusRowMutations'>

/** Status-only changes need session.tabs republishing even without PTY activity, in the list the
 *  row's chat or terminal is in (`getStatusTabList`); a row no record places reaches no list. */
export function installHookStatusSessionTabsRepublish(
  statusStore: StatusStore,
  getRuntime: () => SessionTabsRepublisher | null | undefined
): () => void {
  const unsubscribeMutations = statusStore.subscribeStatusRowMutations((mutation) => {
    const runtime = getRuntime()
    if (!runtime) {
      return
    }
    const paneKeysByList = new Map<string, { list: TabListRef; statusPaneKeys: string[] }>()
    for (const identity of [mutation.before, mutation.after]) {
      const list = identity ? runtime.getStatusTabList(identity) : null
      if (identity && list) {
        const key = `${list.holder ?? 'host'}\0${list.workspaceId}`
        const existing = paneKeysByList.get(key)
        if (existing) {
          existing.statusPaneKeys.push(identity.paneKey)
        } else {
          paneKeysByList.set(key, { list, statusPaneKeys: [identity.paneKey] })
        }
      }
    }
    for (const { list, statusPaneKeys } of paneKeysByList.values()) {
      runtime.touchSessionTabList(list, { statusPaneKeys })
    }
  })
  const unsubscribeFreshness = statusStore.subscribeStatusFreshness((status) => {
    const runtime = getRuntime()
    const list = runtime?.getStatusTabList(status)
    if (runtime && list) {
      runtime.scheduleSessionTabListAgentStatusHeartbeat(list, status.paneKey)
    }
  })
  return () => {
    unsubscribeMutations()
    unsubscribeFreshness()
  }
}
