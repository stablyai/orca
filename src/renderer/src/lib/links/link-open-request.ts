import { cancelPendingEditorLineRevealFrames } from '@/store/slices/editor/focus/editor-focus-reveal'

let lastRequestId = 0
let latestLinkOpenId = 0
let latestJiraOpenId = 0
const listeners = new Set<() => void>()

/** Runs `onReplaced` once, as soon as a newer request makes `isCurrentRequest` false. */
export function subscribeLinkOpenRequests(
  isCurrentRequest: () => boolean,
  onReplaced: () => void
): () => void {
  const listener = (): void => {
    if (!isCurrentRequest()) {
      listeners.delete(listener)
      onReplaced()
    }
  }
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

function startRequest(linkOpen: boolean, jiraIssue: boolean): number {
  const requestId = ++lastRequestId
  if (linkOpen) {
    latestLinkOpenId = requestId
    cancelPendingEditorLineRevealFrames()
  }
  if (jiraIssue) {
    latestJiraOpenId = requestId
  }
  for (const listener of listeners) {
    listener()
  }
  return requestId
}

/** All link surfaces supersede pending opens and line reveals together. */
export function beginLinkOpenRequest(): () => boolean {
  const requestId = startRequest(true, false)
  return () => requestId === latestLinkOpenId
}

/** A Jira issue address the person opened supersedes the earlier ones in this window, whether they
 *  are still reading the issue or getting a browser ready. With `linkOpen` the same request also
 *  supersedes other pending links and line reveals. A browser the person picked leaves them alone. */
export function beginJiraLinkOpenRequest(linkOpen: boolean): number {
  return startRequest(linkOpen, true)
}

export function isCurrentJiraLinkOpen(requestId: number, linkOpen: boolean): boolean {
  return requestId === latestJiraOpenId && (!linkOpen || requestId === latestLinkOpenId)
}
