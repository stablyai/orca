import type { RuntimeClientTarget } from '../../../../shared/remote-runtime/host-catalog/runtime-client-target'

export type StructuredChatTabActivationOptions = { callerOnly?: boolean; shownHere?: boolean }

/** The session.tabs.activate params for one chat. A window that already shows the chat is the local
 *  host's own window: a host-window navigation would echo back late and could re-select it over a
 *  newer pick, so the person types into the wrong chat. Paired phones keep the chat they show, as
 *  with keyboard switches ('caller'). */
export function structuredChatTabActivationParams(
  worktree: string,
  sessionId: string,
  owner: RuntimeClientTarget,
  options?: StructuredChatTabActivationOptions
) {
  const tabId = `agent-session:${sessionId}`
  if (options?.callerOnly) {
    // Why both: navigation scopes new hosts to this client; notifyClients:false protects old hosts.
    return { worktree, tabId, notifyClients: false, navigation: 'caller' as const }
  }
  return options?.shownHere && owner.kind === 'local'
    ? { worktree, tabId, navigation: 'caller' as const }
    : { worktree, tabId }
}
