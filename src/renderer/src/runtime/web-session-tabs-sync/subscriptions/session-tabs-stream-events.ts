import { createListenerSet } from '#shared/collections/listener-set'
import { errorMessage } from '#shared/errors/error-message'

/** The selected workspace a stream shows, as the active subscription opened it. */
export type SessionTabsStreamWorkspace = { environmentId: string; worktreeId: string }

/** A frame the active subscription received for its selected workspace: the host's tab ids in it. */
export type SessionTabsStreamFrame = SessionTabsStreamWorkspace & { tabIds: string[] }

const refusalListeners = new Set<(refused: SessionTabsStreamWorkspace) => void>()
const failedStreams = new Set<string>()
const failureListeners = createListenerSet()
const frameListeners = new Set<(frame: SessionTabsStreamFrame) => void>()

function streamKey(environmentId: string, worktreeId: string): string {
  return `${environmentId}\0${worktreeId}`
}

// What an admission refusal is coded as over a socket; any other error may be gone on the next try.
const ACCESS_REFUSAL_CODES = new Set(['forbidden', 'unauthorized', 'not_found'])

/** Whether a host answered that this window may not read the list. */
export function isSessionTabsAccessRefusal(error: { code: string; message: string }): boolean {
  // In-process, the same refusal is a plain runtime_error.
  return ACCESS_REFUSAL_CODES.has(error.code) || error.message === 'unknown_tab_list_person'
}

export function onSessionTabsStreamRefused(
  listener: (refused: SessionTabsStreamWorkspace) => void
): () => void {
  refusalListeners.add(listener)
  return () => refusalListeners.delete(listener)
}

export function noteSessionTabsStreamRefused(refused: SessionTabsStreamWorkspace): void {
  for (const listener of refusalListeners) {
    listener(refused)
  }
}

/** Whether this workspace's last read failed; its next frame clears it. */
export function hasSessionTabsStreamFailed(environmentId: string, worktreeId: string): boolean {
  return failedStreams.has(streamKey(environmentId, worktreeId))
}

export const subscribeSessionTabsStreamFailures = failureListeners.subscribe

export function noteSessionTabsStreamFailed(failed: SessionTabsStreamWorkspace): void {
  failedStreams.add(streamKey(failed.environmentId, failed.worktreeId))
  failureListeners.notify()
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
  if (failedStreams.delete(streamKey(environmentId, worktreeId))) {
    failureListeners.notify()
  }
  if (frameListeners.size === 0) {
    return
  }
  const tabIds = frame.tabs.map((tab) => tab.id)
  for (const listener of frameListeners) {
    listener({ environmentId, worktreeId, tabIds })
  }
}

export function warnSessionTabsSubscribeFailed(error: unknown): void {
  console.warn('[web-session-tabs-sync] failed to subscribe:', errorMessage(error))
}

export function warnSessionTabsUnsubscribeFailed(error: unknown): void {
  console.warn('[web-session-tabs-sync] failed to unsubscribe:', error)
}
