import { isProjectScopeDenial } from '../../../../../shared/remote-runtime/pairing/project-scoped-method-names'

/** A selected workspace's stream that its host refused or ended, as the active subscription saw it. */
export type SessionTabsStreamEnd = { environmentId: string; worktreeId: string }

/** A frame the active subscription received for its selected workspace: the host's tab ids in it. */
export type SessionTabsStreamFrame = SessionTabsStreamEnd & { tabIds: string[] }

const endListeners = new Set<(end: SessionTabsStreamEnd) => void>()
const frameListeners = new Set<(frame: SessionTabsStreamFrame) => void>()

export function onSessionTabsStreamEnded(
  listener: (end: SessionTabsStreamEnd) => void
): () => void {
  endListeners.add(listener)
  return () => endListeners.delete(listener)
}

export function noteSessionTabsStreamEnded(end: SessionTabsStreamEnd): void {
  for (const listener of endListeners) {
    listener(end)
  }
}

export function onSessionTabsStreamFrame(
  listener: (frame: SessionTabsStreamFrame) => void
): () => void {
  frameListeners.add(listener)
  return () => frameListeners.delete(listener)
}

export function noteSessionTabsStreamFrame(
  environmentId: string,
  worktreeId: string,
  frame: { tabs: readonly { id: string }[] }
): void {
  if (frameListeners.size === 0) {
    return
  }
  const tabIds = frame.tabs.map((tab) => tab.id)
  for (const listener of frameListeners) {
    listener({ environmentId, worktreeId, tabIds })
  }
}

/** Logs a refused stream; false when retrying can't help (a connection limited to shared projects). */
export function noteSessionTabsSubscriptionRefused(message: string): boolean {
  if (isProjectScopeDenial(message)) {
    return false
  }
  console.warn('[web-session-tabs-sync] subscription failed:', message)
  return true
}

export function warnSessionTabsSubscribeFailed(error: unknown): void {
  console.warn(
    '[web-session-tabs-sync] failed to subscribe:',
    error instanceof Error ? error.message : String(error)
  )
}

export function warnSessionTabsUnsubscribeFailed(error: unknown): void {
  console.warn('[web-session-tabs-sync] failed to unsubscribe:', error)
}
