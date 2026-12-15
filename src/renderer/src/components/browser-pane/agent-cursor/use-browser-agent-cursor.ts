import { useEffect, type RefObject } from 'react'
import type { BrowserAgentCursorEvent } from '../../../../../shared/browser/automation/browser-agent-activity-contract'
import { createAgentCursor, type AgentCursorController } from './agent-cursor-motion'
import { attachBrowserAgentCursorSink } from './browser-agent-activity-state'
import { readPrefersReducedMotion } from '@/hooks/theme/usePrefersReducedMotion'

const AGENT_ACTIVE_ATTRIBUTE = 'data-agent-active'
const GLOW_FADE_MS = 320
const PRESS_RING_MS = 450
const CURSOR_LAYER_REMOVE_FALLBACK_MS = 2000
// Auto-deactivate if a streamed pointer arrives without a matching active signal (e.g. delayed frame after stop).
const ORPHAN_POINTER_IDLE_MS = 1200
// Cap how long an unconfirmed pointer can be replayed when activation arrives later across a separate channel.
const ORPHAN_POINTER_REPLAY_MAX_AGE_MS = 5000

/** Whether a person could see the page right now; hidden pages take the cursor without waiting. */
function isOnScreen(page: HTMLElement, rect: DOMRect): boolean {
  return (
    document.visibilityState === 'visible' &&
    rect.width > 0 &&
    rect.height > 0 &&
    rect.right > 0 &&
    rect.bottom > 0 &&
    rect.left < window.innerWidth &&
    rect.top < window.innerHeight &&
    page.checkVisibility({ opacityProperty: true, visibilityProperty: true })
  )
}

/**
 * Draws the agent's glow and cursor over a page: its webview, or the frame of a streamed page.
 * The layer is created inside `getHost()`, which must stack above the page, only once an agent
 * drives the page, so other pages cost nothing.
 */
export function useBrowserAgentCursor(
  browserPageId: string,
  pageRef: RefObject<HTMLElement | null>,
  getHost: () => HTMLElement | null
): void {
  useEffect(() => {
    let drawn: { layer: HTMLDivElement; cursor: AgentCursorController } | null = null
    let active = false
    let deactivating = false
    let cursorHidden = true
    let removeNotBefore = 0
    let lastPressAt = -Infinity
    let removalTimer: ReturnType<typeof setTimeout> | null = null
    let fallbackTimer: ReturnType<typeof setTimeout> | null = null
    let orphanTimer: ReturnType<typeof setTimeout> | null = null
    let lastOrphanEvent: { event: BrowserAgentCursorEvent; at: number } | null = null
    let awaitedSequence: number | null = null

    const clearOrphanTimer = (): void => {
      if (orphanTimer !== null) {
        clearTimeout(orphanTimer)
        orphanTimer = null
      }
    }

    const clearRemovalTimers = (): void => {
      deactivating = false
      if (removalTimer !== null) {
        clearTimeout(removalTimer)
        removalTimer = null
      }
      if (fallbackTimer !== null) {
        clearTimeout(fallbackTimer)
        fallbackTimer = null
      }
    }

    const flushAwaitedSequence = (): void => {
      if (awaitedSequence !== null) {
        const sequence = awaitedSequence
        awaitedSequence = null
        window.api.browser.agentCursorArrived(sequence)
      }
    }

    const removeDrawn = (): void => {
      clearOrphanTimer()
      clearRemovalTimers()
      flushAwaitedSequence()
      drawn?.cursor.destroy()
      drawn?.layer.remove()
      drawn = null
      cursorHidden = true
    }

    const tryRemoveAfterFade = (): void => {
      if (!deactivating || active || !drawn || !cursorHidden) {
        return
      }
      const remaining = removeNotBefore - performance.now()
      if (remaining <= 0) {
        removeDrawn()
        return
      }
      if (removalTimer !== null) {
        clearTimeout(removalTimer)
      }
      removalTimer = setTimeout(() => {
        removalTimer = null
        if (deactivating && !active && cursorHidden) {
          removeDrawn()
        }
      }, remaining)
    }

    const deactivate = (): void => {
      clearOrphanTimer()
      if (!drawn || deactivating) {
        return
      }
      deactivating = true
      drawn.layer.toggleAttribute(AGENT_ACTIVE_ATTRIBUTE, false)
      const now = performance.now()
      const glowDelay = readPrefersReducedMotion() ? 0 : GLOW_FADE_MS
      const ringRemaining = Math.max(0, lastPressAt + PRESS_RING_MS - now)
      removeNotBefore = now + Math.max(glowDelay, ringRemaining)
      cursorHidden = false
      // Bounded fallback cleans up if the tab is backgrounded and rAF stalls before onHidden fires.
      fallbackTimer = setTimeout(() => {
        fallbackTimer = null
        if (deactivating && !active) {
          removeDrawn()
        }
      }, CURSOR_LAYER_REMOVE_FALLBACK_MS)
      drawn.cursor.setVisible(false)
    }

    const armOrphanDeactivation = (): void => {
      clearOrphanTimer()
      orphanTimer = setTimeout(() => {
        orphanTimer = null
        if (!active) {
          deactivate()
        }
      }, ORPHAN_POINTER_IDLE_MS)
    }

    const ensureDrawn = (
      host: HTMLElement
    ): { layer: HTMLDivElement; cursor: AgentCursorController } => {
      if (drawn?.layer.parentElement === host) {
        return drawn
      }
      removeDrawn()
      const layer = document.createElement('div')
      layer.className = 'browser-agent-cursor-layer'
      layer.setAttribute('aria-hidden', 'true')
      host.appendChild(layer)
      const cursor = createAgentCursor(layer, {
        reducedMotion: readPrefersReducedMotion,
        onArrived: (sequence) => {
          if (awaitedSequence === sequence) {
            awaitedSequence = null
            window.api.browser.agentCursorArrived(sequence)
          }
        },
        onHidden: () => {
          cursorHidden = true
          tryRemoveAfterFade()
        }
      })
      drawn = { layer, cursor }
      return drawn
    }

    const showCursor = (event: BrowserAgentCursorEvent): boolean => {
      const pageElement = pageRef.current
      const host = getHost()
      const page = pageElement?.getBoundingClientRect()
      if (!pageElement || !host || !page || !isOnScreen(pageElement, page)) {
        // A hidden page has no box to map onto; the cursor returns at the agent's next action there.
        drawn?.cursor.setVisible(false)
        return false
      }
      clearRemovalTimers()
      const { layer, cursor } = ensureDrawn(host)
      layer.toggleAttribute(AGENT_ACTIVE_ATTRIBUTE, true)
      const layerRect = layer.getBoundingClientRect()
      const point = {
        x: page.left - layerRect.left + (event.x * page.width) / event.viewportWidth,
        y: page.top - layerRect.top + (event.y * page.height) / event.viewportHeight
      }
      flushAwaitedSequence()
      awaitedSequence = event.awaitsArrival ? event.sequence : null
      cursorHidden = false
      cursor.moveTo(point, event.sequence)
      if (event.press) {
        lastPressAt = performance.now()
        cursor.press()
      }
      return true
    }

    const detach = attachBrowserAgentCursorSink(browserPageId, {
      show: (event) => {
        const shown = showCursor(event)
        if (!active) {
          if (shown) {
            lastOrphanEvent = { event, at: performance.now() }
            armOrphanDeactivation()
          } else {
            lastOrphanEvent = null
          }
        }
        return shown
      },
      setActive: (nextActive) => {
        active = nextActive
        if (!nextActive) {
          lastOrphanEvent = null
          deactivate()
          return
        }
        const wasDeactivating = deactivating
        clearOrphanTimer()
        clearRemovalTimers()
        const pendingOrphan = lastOrphanEvent
        lastOrphanEvent = null
        // The glow shows while the agent works, even before it moves the pointer.
        const host = getHost()
        if (host) {
          ensureDrawn(host).layer.toggleAttribute(AGENT_ACTIVE_ATTRIBUTE, true)
        }
        if (
          pendingOrphan &&
          (cursorHidden || wasDeactivating) &&
          performance.now() - pendingOrphan.at <= ORPHAN_POINTER_REPLAY_MAX_AGE_MS
        ) {
          showCursor({ ...pendingOrphan.event, press: false, awaitsArrival: false })
        }
      }
    })

    return () => {
      detach()
      lastOrphanEvent = null
      removeDrawn()
    }
  }, [browserPageId, pageRef, getHost])
}
