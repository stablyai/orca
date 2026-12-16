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
  notifyListeners()
  return requestId
}

function notifyListeners(): void {
  for (const listener of listeners) {
    listener()
  }
}

/** All link surfaces supersede pending opens and line reveals together. */
export function beginLinkOpenRequest(): () => boolean {
  const requestId = startRequest(true, false)
  return () => requestId === latestLinkOpenId
}

/** Every Jira open replaces the pending Jira opens in this window. With `linkOpen` it also replaces
 *  pending links and line reveals; explicit browser choices replace pending Jira opens without
 *  cancelling editor navigation. */
export function beginJiraLinkOpenRequest(linkOpen: boolean): number {
  return startRequest(linkOpen, true)
}

/** An approved plugin link keeps its click order: its reserved Jira request takes the link-open
 *  place only while nothing newer started. A late reply must leave newer navigation and independent
 *  line reveals alone. */
export function claimLinkOpenRequest(requestId: number): void {
  if (requestId === latestJiraOpenId && requestId > latestLinkOpenId) {
    latestLinkOpenId = requestId
    notifyListeners()
  }
}

export function isCurrentJiraLinkOpen(requestId: number, linkOpen: boolean): boolean {
  return requestId === latestJiraOpenId && (!linkOpen || requestId === latestLinkOpenId)
}
