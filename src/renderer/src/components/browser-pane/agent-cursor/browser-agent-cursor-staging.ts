import type { BrowserAgentCursorEvent } from '../../../../../shared/browser/automation/browser-agent-activity-contract'

export const PENDING_CURSOR_MAX_AGE_MS = 1200
const MAX_TRACKED_PAGES = 200
const MAX_RETIRED_ACTIVITIES_PER_PAGE = 8

export type StagedCursorPoint = {
  event: BrowserAgentCursorEvent
  at: number
}

type CursorStaging = {
  pending?: StagedCursorPoint
  retracted?: { activityId: string; point?: StagedCursorPoint }
  stoppedAt?: number
  retired: Set<string>
}

const stagingByPage = new Map<string, CursorStaging>()

function writableStaging(pageId: string): CursorStaging {
  const staging = stagingByPage.get(pageId) ?? { retired: new Set<string>() }
  stagingByPage.delete(pageId)
  stagingByPage.set(pageId, staging)
  if (stagingByPage.size > MAX_TRACKED_PAGES) {
    const oldest = stagingByPage.keys().next().value
    if (oldest !== undefined) {
      stagingByPage.delete(oldest)
    }
  }
  return staging
}

export function isRetiredActivityId(pageId: string, activityId: string): boolean {
  return stagingByPage.get(pageId)?.retired.has(activityId) === true
}

export function reaffirmBrowserAgentActivity(pageId: string, activityId: string): void {
  stagingByPage.get(pageId)?.retired.delete(activityId)
}

export function retireBrowserAgentActivity(
  pageId: string,
  activityId: string | undefined,
  at: number
): void {
  const staging = writableStaging(pageId)
  const pendingId = staging.pending?.event.activityId
  if (!pendingId || pendingId === activityId) {
    staging.pending = undefined
  }
  staging.stoppedAt = at
  if (activityId === undefined) {
    return
  }
  const { retired } = staging
  retired.add(activityId)
  if (retired.size > MAX_RETIRED_ACTIVITIES_PER_PAGE) {
    const oldest = retired.values().next().value
    if (oldest !== undefined) {
      retired.delete(oldest)
    }
  }
}

export function retractActivityCursor(pageId: string, activityId?: string): void {
  const staging = activityId ? writableStaging(pageId) : stagingByPage.get(pageId)
  if (staging) {
    staging.pending = staging.pending?.event.activityId ? staging.pending : undefined
    if (activityId) {
      staging.retracted = { activityId }
    }
  }
}

export function discardRetractedCursor(pageId: string): void {
  const staging = stagingByPage.get(pageId)
  if (staging) {
    staging.retracted = undefined
  }
}

export function stageActivityCursor(event: BrowserAgentCursorEvent, at: number): void {
  const staging = writableStaging(event.browserPageId)
  if (event.activityId && staging.retired.has(event.activityId)) {
    // A visibility retraction can be reversed only by the same host activity.
    if (staging.retracted?.activityId === event.activityId) {
      staging.retracted.point = { event, at }
    }
    return
  }
  // After a stop, an untagged press may still belong to the previous command.
  const recentlyStopped =
    staging.stoppedAt !== undefined && at - staging.stoppedAt <= PENDING_CURSOR_MAX_AGE_MS
  const point =
    recentlyStopped && !event.activityId && event.press ? { ...event, press: false } : event
  staging.pending = { event: point, at }
}

export function takeStagedActivityCursor(
  pageId: string,
  now: number,
  activityId?: string
): StagedCursorPoint | undefined {
  const staging = stagingByPage.get(pageId)
  const retracted = staging?.retracted
  const restored = retracted && retracted.activityId === activityId ? retracted.point : undefined
  discardRetractedCursor(pageId)
  const entry = restored ?? staging?.pending
  if (!entry || (activityId && entry.event.activityId !== activityId)) {
    return undefined
  }
  if (!restored) {
    clearStagedCursor(pageId)
  }
  if (now - entry.at <= PENDING_CURSOR_MAX_AGE_MS) {
    return entry
  }
  return activityId ? { ...entry, event: { ...entry.event, press: false } } : undefined
}

export function clearStagedCursor(pageId: string): void {
  const staging = stagingByPage.get(pageId)
  if (staging?.stoppedAt !== undefined) {
    staging.pending = undefined
    staging.retracted = undefined
  } else {
    stagingByPage.delete(pageId)
  }
}

export function forgetStagedBrowserAgentPage(pageId: string): void {
  stagingByPage.delete(pageId)
}
