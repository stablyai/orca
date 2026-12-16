// Display-only mirror of which pages agents drive: main's for its own pages, a paired host's rows for pages it runs.
import { useSyncExternalStore } from 'react'
import type {
  BrowserAgentCursorEvent,
  BrowserAgentPointerPoint
} from '../../../../../shared/browser/automation/browser-agent-activity-contract'
import {
  clearStagedCursor,
  discardRetractedCursor,
  forgetStagedBrowserAgentPage,
  isRetiredActivityId,
  reaffirmBrowserAgentActivity,
  retireBrowserAgentActivity,
  retractActivityCursor,
  stageActivityCursor,
  takeStagedActivityCursor,
  type StagedCursorPoint
} from './browser-agent-cursor-staging'

/** A mounted page draws the cursor and glow; `show` says whether it will report the arrival. */
type BrowserAgentCursorSink = {
  show: (event: BrowserAgentCursorEvent, receivedAt?: number) => boolean
  setActive: (active: boolean, options?: { resetCursor?: boolean }) => void
  onRevealed?: () => void
}

type BrowserAgentActivity = {
  streamed: boolean
  activityId?: string
  controllerHostLabel?: string
  cursor?: StagedCursorPoint
}

const activeByPage = new Map<string, BrowserAgentActivity>()
/** Activity no chat claimed: older CLIs, remote hosts and terminal agents. */
const lastUnclaimedPageIdByWorktree = new Map<string, string>()
const lastPageIdByChatSession = new Map<string, string>()
const sinksByPage = new Map<string, BrowserAgentCursorSink>()
const listeners = new Set<() => void>()

const MAX_TRACKED_LAST_PAGES = 200

function nowMs(): number {
  return typeof performance !== 'undefined' ? performance.now() : Date.now()
}

function setBoundedLastPage(map: Map<string, string>, key: string, browserPageId: string): void {
  map.delete(key)
  map.set(key, browserPageId)
  if (map.size > MAX_TRACKED_LAST_PAGES) {
    const oldest = map.keys().next().value
    if (oldest !== undefined) {
      map.delete(oldest)
    }
  }
}

function notify(): void {
  for (const listener of listeners) {
    listener()
  }
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

export function setBrowserAgentPageActive(
  browserPageId: string,
  active: boolean,
  worktreeId: string | null,
  controllerHostLabel?: string,
  agentSessionId?: string
): void {
  const previous = activeByPage.get(browserPageId)
  if (!active && previous?.streamed) {
    return
  }
  if (active) {
    clearStagedCursor(browserPageId)
  }
  updateBrowserAgentPage(
    browserPageId,
    active ? { streamed: false, controllerHostLabel } : null,
    worktreeId,
    agentSessionId
  )
}

/** A paired host's row can clear its own mark, never a local command's. Null means the page left the server. */
export function mirrorBrowserAgentPageActive(
  browserPageId: string,
  status: boolean | null | 'retracted',
  worktreeId: string,
  activityId?: string
): void {
  const previous = activeByPage.get(browserPageId)
  if (status === 'retracted') {
    retractActivityCursor(browserPageId, previous?.activityId)
  } else if (status === null) {
    clearStagedCursor(browserPageId)
  } else if (status === false) {
    discardRetractedCursor(browserPageId)
  }
  const active = status === true
  const unchanged = previous ? active && previous.activityId === activityId : !active
  if (previous?.streamed === false || unchanged) {
    return
  }
  updateBrowserAgentPage(browserPageId, active ? { streamed: true, activityId } : null, worktreeId)
}

function updateBrowserAgentPage(
  browserPageId: string,
  activity: BrowserAgentActivity | null,
  worktreeId: string | null,
  agentSessionId?: string
): void {
  const previous = activeByPage.get(browserPageId)
  const starting =
    activity !== null &&
    (previous?.streamed !== activity.streamed || previous.activityId !== activity.activityId)
  const now = nowMs()
  const pending =
    starting && activity.streamed
      ? takeStagedActivityCursor(browserPageId, now, activity.activityId)
      : undefined
  if (previous && (!activity || starting)) {
    const previousId = previous.activityId ?? previous.cursor?.event.activityId
    retireBrowserAgentActivity(browserPageId, previousId, now)
  }
  if (activity) {
    if (activity.activityId) {
      reaffirmBrowserAgentActivity(browserPageId, activity.activityId)
    }
    activity.cursor = starting ? pending : previous?.cursor
    activeByPage.set(browserPageId, activity)
    if (agentSessionId) {
      setBoundedLastPage(lastPageIdByChatSession, agentSessionId, browserPageId)
    } else if (worktreeId) {
      setBoundedLastPage(lastUnclaimedPageIdByWorktree, worktreeId, browserPageId)
    }
  } else {
    activeByPage.delete(browserPageId)
  }
  const sink = sinksByPage.get(browserPageId)
  sink?.setActive(Boolean(activity), { resetCursor: starting })
  if (pending) {
    sink?.show(pending.event, pending.at)
  }
  notify()
}

/** Streamed points may arrive ahead of the host's activity snapshot. */
export function createStreamedBrowserAgentCursor(
  getBrowserPageId: () => string
): (point: BrowserAgentPointerPoint) => void {
  let sequence = 0
  return (point) => {
    const event = {
      ...point,
      browserPageId: getBrowserPageId(),
      sequence: ++sequence,
      awaitsArrival: false
    }
    const active = activeByPage.get(event.browserPageId)
    if (!active || (active.activityId && active.activityId !== event.activityId)) {
      stageActivityCursor(event, nowMs())
    } else if (active.streamed) {
      deliverCursor(active, event)
    }
  }
}

/** Answers whether a mounted, visible page took the cursor; false means nobody will see it. */
export function showBrowserAgentCursor(event: BrowserAgentCursorEvent): boolean {
  const active = activeByPage.get(event.browserPageId)
  return active && !active.streamed ? deliverCursor(active, event) : false
}

function deliverCursor(active: BrowserAgentActivity, event: BrowserAgentCursorEvent): boolean {
  if (event.activityId && isRetiredActivityId(event.browserPageId, event.activityId)) {
    return false
  }
  const at = nowMs()
  active.cursor = { event, at }
  return sinksByPage.get(event.browserPageId)?.show(event, at) ?? false
}

/** Registers the page's agent layer, lit if an agent drives the page, cursor where it last acted. */
export function attachBrowserAgentCursorSink(
  browserPageId: string,
  sink: BrowserAgentCursorSink
): () => void {
  sinksByPage.set(browserPageId, sink)
  const active = activeByPage.get(browserPageId)
  sink.setActive(Boolean(active))
  if (active?.cursor) {
    sink.show({ ...active.cursor.event, press: false, awaitsArrival: false }, active.cursor.at)
  }
  return () => {
    if (sinksByPage.get(browserPageId) === sink) {
      sinksByPage.delete(browserPageId)
    }
  }
}

/** Notifies a mounted cursor sink when its page or pane reveals at unchanged dimensions (e.g. opacity 0 -> 1). */
export function notifyBrowserAgentPageRevealed(browserPageId: string): void {
  sinksByPage.get(browserPageId)?.onRevealed?.()
}

export function useBrowserAgentDrivesAnyPage(
  browserPageIds: readonly (string | null | undefined)[]
): boolean {
  const drives = (): boolean => browserPageIds.some((id) => id != null && activeByPage.has(id))
  return useSyncExternalStore(subscribe, drives, drives)
}

/** The SSH host controlling any of these pages, or null when none is (or a local agent is). */
export function useBrowserAgentControllerHost(
  browserPageIds: readonly (string | null | undefined)[]
): string | null {
  const read = (): string | null => {
    for (const id of browserPageIds) {
      const host = id != null && activeByPage.get(id)?.controllerHostLabel
      if (host) {
        return host
      }
    }
    return null
  }
  return useSyncExternalStore(subscribe, read, read)
}

/** The page this chat's agent drove most recently; until it has claimed any, what an unclaimed agent in its worktree drove. */
export function useLastBrowserAgentPageId(
  worktreeId: string | null,
  chatSessionId: string | null
): string | null {
  // A chat that claimed activity names itself on this host, so unclaimed activity is another agent's.
  const read = (): string | null =>
    (chatSessionId ? lastPageIdByChatSession.get(chatSessionId) : undefined) ??
    (worktreeId ? lastUnclaimedPageIdByWorktree.get(worktreeId) : undefined) ??
    null
  return useSyncExternalStore(subscribe, read, read)
}

/** Drop cached activity state referencing a closed browser page. */
export function forgetBrowserAgentPage(browserPageId: string): void {
  let changed = activeByPage.delete(browserPageId)
  if (changed) {
    sinksByPage.get(browserPageId)?.setActive(false)
  }
  forgetStagedBrowserAgentPage(browserPageId)
  for (const [sessionId, pageId] of lastPageIdByChatSession) {
    if (pageId === browserPageId) {
      lastPageIdByChatSession.delete(sessionId)
      changed = true
    }
  }
  for (const [worktreeId, pageId] of lastUnclaimedPageIdByWorktree) {
    if (pageId === browserPageId) {
      lastUnclaimedPageIdByWorktree.delete(worktreeId)
      changed = true
    }
  }
  if (changed) {
    notify()
  }
}

/** Drop unclaimed browser activity cached for a removed workspace. */
export function forgetBrowserAgentWorktree(worktreeId: string): void {
  if (lastUnclaimedPageIdByWorktree.delete(worktreeId)) {
    notify()
  }
}
