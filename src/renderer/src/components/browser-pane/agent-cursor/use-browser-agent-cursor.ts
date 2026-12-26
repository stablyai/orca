import { useEffect, useLayoutEffect, type RefObject } from 'react'
import type { BrowserAgentCursorEvent } from '../../../../../shared/browser/automation/browser-agent-activity-contract'
import { createAgentCursor, type AgentCursorController } from './agent-cursor-motion'
import { createDeferredCursorReplay } from './agent-cursor-measurable-retry'
import {
  attachBrowserAgentCursorSink,
  notifyBrowserAgentPageRevealed
} from '@/lib/browser/agent-activity/browser-agent-activity-state'
import { readPrefersReducedMotion } from '@/hooks/theme/usePrefersReducedMotion'
import { forceLayoutReflow } from '@/lib/overlay-interaction/force-layout-reflow'

const AGENT_ACTIVE_ATTRIBUTE = 'data-agent-active'
const GLOW_FADE_FALLBACK_MS = 450
const CURSOR_LAYER_REMOVE_FALLBACK_MS = 2000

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

function getRunningOpacityTransition(glow: HTMLElement): Animation | null {
  if (typeof glow.getAnimations !== 'function') {
    return null
  }
  return (
    glow.getAnimations().find((animation) => {
      const property = 'transitionProperty' in animation ? animation.transitionProperty : null
      return property === 'opacity' && animation.playState === 'running'
    }) ?? null
  )
}

function hasActiveGlowOpacityTransition(glow: HTMLElement): boolean {
  if (readPrefersReducedMotion() || typeof getComputedStyle !== 'function') {
    return false
  }
  const style = getComputedStyle(glow)
  const opacity = Number.parseFloat(style.opacity)
  const duration = Number.parseFloat(style.transitionDuration)
  return Number.isFinite(opacity) && opacity > 0 && Number.isFinite(duration) && duration > 0
}

/**
 * Draws the agent's glow and cursor over a page: its webview, or the frame of a streamed page.
 * The layer is created inside `getHost()`, which must stack above the page, only once an agent
 * drives the page, so other pages cost nothing.
 */
export function useBrowserAgentCursor(
  browserPageId: string,
  pageRef: RefObject<HTMLElement | null>,
  getHost: () => HTMLElement | null,
  isActive = true
): void {
  useLayoutEffect(() => {
    if (isActive) {
      notifyBrowserAgentPageRevealed(browserPageId)
    }
  }, [browserPageId, isActive])

  useEffect(() => {
    let drawn: {
      layer: HTMLDivElement
      glow: HTMLDivElement
      cursor: AgentCursorController
    } | null = null
    let active = false
    let deactivating = false
    let deactivationGeneration = 0
    let cursorHidden = true
    let glowSettled = true
    let cleanupGlowListener: (() => void) | null = null
    let glowFallbackTimer: ReturnType<typeof setTimeout> | null = null
    let fallbackTimer: ReturnType<typeof setTimeout> | null = null
    let awaitedSequence: number | null = null

    const clearGlowFadeWait = (): void => {
      cleanupGlowListener?.()
      cleanupGlowListener = null
      if (glowFallbackTimer !== null) {
        clearTimeout(glowFallbackTimer)
        glowFallbackTimer = null
      }
    }

    const clearDeactivation = (): void => {
      deactivating = false
      deactivationGeneration += 1
      glowSettled = true
      clearGlowFadeWait()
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
      clearDeactivation()
      flushAwaitedSequence()
      drawn?.cursor.destroy()
      drawn?.layer.remove()
      drawn = null
      cursorHidden = true
    }

    const tryRemove = (): void => {
      if (
        !deactivating ||
        active ||
        !drawn ||
        !cursorHidden ||
        !glowSettled ||
        drawn.cursor.hasActivePressRings()
      ) {
        return
      }
      removeDrawn()
    }

    const deactivate = (): void => {
      if (!drawn || deactivating) {
        return
      }
      deactivating = true
      deactivationGeneration += 1
      const currentDeactivation = deactivationGeneration
      const { layer, glow, cursor } = drawn
      const waitForGlow = hasActiveGlowOpacityTransition(glow)
      layer.toggleAttribute(AGENT_ACTIVE_ATTRIBUTE, false)
      clearGlowFadeWait()
      if (waitForGlow) {
        glowSettled = false
        const settleGlow = (): void => {
          if (!deactivating || active || deactivationGeneration !== currentDeactivation) {
            return
          }
          clearGlowFadeWait()
          glowSettled = true
          tryRemove()
        }
        // Flush style so Chromium registers the new outgoing opacity transition before we bind to it.
        forceLayoutReflow(glow)
        const outgoingTransition = getRunningOpacityTransition(glow)
        if (outgoingTransition) {
          void outgoingTransition.finished.then(settleGlow, settleGlow)
        } else {
          const onTransitionEnd = (event: TransitionEvent): void => {
            if (event.target === glow && event.propertyName === 'opacity') {
              settleGlow()
            }
          }
          const onTransitionCancel = (event: TransitionEvent): void => {
            if (event.target !== glow || event.propertyName !== 'opacity') {
              return
            }
            // A reversed fade-in firing transitioncancel while the new fade-out is running must not settle early.
            if (getRunningOpacityTransition(glow)) {
              return
            }
            settleGlow()
          }
          glow.addEventListener('transitionend', onTransitionEnd)
          glow.addEventListener('transitioncancel', onTransitionCancel)
          cleanupGlowListener = () => {
            glow.removeEventListener('transitionend', onTransitionEnd)
            glow.removeEventListener('transitioncancel', onTransitionCancel)
          }
        }
        // Bounded fallback cleans up if a backgrounded tab drops transitionend/finished.
        glowFallbackTimer = setTimeout(settleGlow, GLOW_FADE_FALLBACK_MS)
      } else {
        glowSettled = true
      }
      cursorHidden = false
      // Bounded fallback cleans up if the tab is backgrounded and rAF stalls before onHidden fires.
      fallbackTimer = setTimeout(() => {
        fallbackTimer = null
        if (deactivating && !active && deactivationGeneration === currentDeactivation) {
          removeDrawn()
        }
      }, CURSOR_LAYER_REMOVE_FALLBACK_MS)
      cursor.setVisible(false)
    }

    const ensureDrawn = (
      host: HTMLElement
    ): { layer: HTMLDivElement; glow: HTMLDivElement; cursor: AgentCursorController } => {
      if (drawn?.layer.parentElement === host) {
        return drawn
      }
      removeDrawn()
      const layer = document.createElement('div')
      layer.className = 'browser-agent-cursor-layer'
      layer.setAttribute('aria-hidden', 'true')
      const glow = document.createElement('div')
      glow.className = 'browser-agent-cursor-glow'
      layer.appendChild(glow)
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
          tryRemove()
        },
        onPressRingsSettled: () => {
          tryRemove()
        }
      })
      drawn = { layer, glow, cursor }
      return drawn
    }

    const drawCursor = (event: BrowserAgentCursorEvent): boolean => {
      if (!active) {
        return false
      }
      const pageElement = pageRef.current
      const host = getHost()
      const page = pageElement?.getBoundingClientRect()
      if (!pageElement || !host || !page || !isOnScreen(pageElement, page)) {
        // A hidden or not-yet-mounted frame has no box to map onto; hide live cursor until measurable.
        drawn?.cursor.setVisible(false)
        return false
      }
      clearDeactivation()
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
        cursor.press(point)
      }
      return true
    }

    const deferredReplay = createDeferredCursorReplay({
      isActive: () => active,
      getPageElement: () => pageRef.current,
      getHost,
      tryShow: drawCursor
    })

    const showCursor = (event: BrowserAgentCursorEvent, receivedAt?: number): boolean => {
      if (!active) {
        return false
      }
      if (drawCursor(event)) {
        deferredReplay.clear()
        return true
      }
      deferredReplay.defer(event, receivedAt)
      return false
    }

    // Placement can supply the host after activation, even for a command without a pointer.
    const ensureActiveLayer = (): void => {
      const host = active && getHost()
      if (host) {
        ensureDrawn(host).layer.toggleAttribute(AGENT_ACTIVE_ATTRIBUTE, true)
      }
    }

    const detach = attachBrowserAgentCursorSink(browserPageId, {
      show: (event, receivedAt) => showCursor(event, receivedAt),
      onRevealed: () => {
        ensureActiveLayer()
        deferredReplay.retryNow()
      },
      setActive: (nextActive, options) => {
        active = nextActive
        if (!nextActive) {
          deferredReplay.clear()
          deactivate()
          return
        }
        if (options?.resetCursor) {
          deferredReplay.clear()
          flushAwaitedSequence()
          drawn?.cursor.reset()
        }
        clearDeactivation()
        ensureActiveLayer()
      }
    })

    return () => {
      deferredReplay.clear()
      detach()
      removeDrawn()
    }
  }, [browserPageId, pageRef, getHost])
}
