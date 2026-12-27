import { BrowserGuestPriorityIndex } from '../../../shared/browser/guest-lifecycle/browser-guest-priority-index'
import { getBrowserPageIdleDiscard } from './browser-page-idle-discard'
import { claims, pages, type Claim } from './browser-page-memory-state'

// Spans an agent's pauses between steps; a page it has left alone goes back to Memory Saver.
const AGENT_PAGE_HOLD_IDLE_MS = 30 * 60_000

const holdExpiries = new BrowserGuestPriorityIndex<Claim>()
let holdTimer: ReturnType<typeof setTimeout> | undefined
let holdTimerDeadline: number | undefined

function syncHoldTimer(): void {
  const next = holdExpiries.peek()
  if (!next) {
    clearTimeout(holdTimer)
    holdTimer = undefined
    holdTimerDeadline = undefined
    return
  }
  if (holdTimer !== undefined && holdTimerDeadline === next.key) {
    return
  }
  clearTimeout(holdTimer)
  holdTimerDeadline = next.key
  holdTimer = setTimeout(expireAgentHolds, Math.max(0, next.key - Date.now()))
  holdTimer.unref?.()
}

export function unscheduleAgentBrowserPageHold(pageId: string): void {
  holdExpiries.delete(pageId)
  syncHoldTimer()
}

export function hasScheduledAgentBrowserPageHold(pageId: string): boolean {
  return holdExpiries.has(pageId)
}

export function scheduleAgentBrowserPageHold(pageId: string, claim: Claim): void {
  holdExpiries.set(pageId, claim, Date.now() + AGENT_PAGE_HOLD_IDLE_MS)
  syncHoldTimer()
}

export function holdAgentBrowserPage(pageId: string, claim: Claim): void {
  claim.held = true
  // Count idle time after the current operation finishes instead of waking up mid-command.
  if (claim.operations > 0) {
    unscheduleAgentBrowserPageHold(pageId)
  } else {
    scheduleAgentBrowserPageHold(pageId, claim)
  }
}

function expireAgentHolds(): void {
  holdTimer = undefined
  holdTimerDeadline = undefined
  const now = Date.now()
  try {
    while (true) {
      const next = holdExpiries.peek()
      if (!next || next.key > now) {
        break
      }
      holdExpiries.pop()
      releaseAgentHold(next.pageId, next.entry)
    }
  } finally {
    syncHoldTimer()
  }
}

function releaseAgentHold(pageId: string, claim: Claim): void {
  if (claims.get(pageId) !== claim || claim.operations > 0) {
    return
  }
  claim.held = false
  const page = pages.get(pageId)
  if (page?.claim !== claim) {
    if (!pages.has(pageId)) {
      claims.delete(pageId)
    }
    return
  }
  const releaseThrottle = page.releaseThrottle
  page.releaseThrottle = null
  try {
    releaseThrottle?.()
  } catch {
    console.warn('[BrowserManager] Agent hold throttle release failed')
  }
  page.invalidation?.notify()
  // Memory Saver's attempt during the hold was refused; without this the page waits to be shown again.
  getBrowserPageIdleDiscard().rearm(pageId)
}
