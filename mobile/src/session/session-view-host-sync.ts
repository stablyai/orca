import type { RpcClient } from '../transport/rpc/rpc-client-contract'
import type { MobileSessionView } from '../storage/session-view-preferences'
import { sessionTabSetProps } from './tabs/mobile-session-tab-write-operations'

/** The Chat/terminal choice each tab's host stores; tabs from older hosts have none. */
export function hostSessionViewsByTabId(
  tabs: readonly { type: string; id: string; viewMode?: MobileSessionView }[]
): ReadonlyMap<string, MobileSessionView> {
  const views = new Map<string, MobileSessionView>()
  for (const tab of tabs) {
    if (tab.type === 'terminal' && tab.viewMode) {
      views.set(tab.id, tab.viewMode)
    }
  }
  return views
}

/** Stores the pick on the host so the desktop and other clients open the tab the same way; false when the host did not take it. */
export async function sendSessionViewToHost(
  client: RpcClient | null,
  worktreeId: string,
  tabId: string,
  view: MobileSessionView
): Promise<boolean> {
  if (!client) {
    return false
  }
  try {
    const reply = await sessionTabSetProps.request(client, {
      worktree: `id:${worktreeId}`,
      tabId,
      viewMode: view
    })
    return sessionTabSetProps.interpret(reply).accepted
  } catch {
    return false
  }
}
