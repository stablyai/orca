import {
  getOverlayFocusOwners,
  isOverlayFocusSourceDismissed,
  isRegisteredOverlayFocusOwner,
  NON_OWNING_SURFACES,
  overlayFocusContains,
  subscribeOverlayCloses,
  subscribeOverlayFocusChanges
} from '@/lib/overlay-interaction/overlay-focus-ownership'
import { getVisibleOverlays } from '@/lib/overlay-interaction/visible-overlay'
import type { SettingsDeepLinkTargetWatch } from '../navigation/settings-deep-link-target-watcher'
import { TARGET_WAIT_TIMEOUT_MS } from '../navigation/settings-deep-link-target-watcher'
import { AGENT_SETTINGS_TARGET_WAIT_MS } from '../agents/agent-settings-navigation'
import type { SettingsFocusChain, SettingsFocusReadiness } from './settings-nav-drawer-handle'
import { SETTINGS_SEARCH_RESULTS_SELECTOR } from './use-settings-keyboard-effects'

/** Longer than any destination work can legitimately live; a backstop, never the normal path. */
export const SETTINGS_FOCUS_DEADLINE_MS =
  Math.max(TARGET_WAIT_TIMEOUT_MS, AGENT_SETTINGS_TARGET_WAIT_MS) + 1000

export type SettingsFocusSettlementDeps = {
  isCurrent: (token: number) => boolean
  isReady: (readiness: SettingsFocusReadiness) => boolean
  destinationBusy: () => boolean
  liveWatches: () => readonly SettingsDeepLinkTargetWatch[]
  setProgressListener: (listener: (() => void) | null) => void
  /** Produces a commit of the shell layout so a request made outside it is evaluated postcommit. */
  scheduleCommit: () => void
}

type FocusRequest = {
  token: number
  chain: SettingsFocusChain
  ready?: SettingsFocusReadiness
  awaited: HTMLElement | null
  wakes: (() => void)[]
  guards: (() => void)[]
}

function isDocumentRoot(element: Element | null): boolean {
  return element === null || element === document.body || element === document.documentElement
}

function isVisible(element: HTMLElement): boolean {
  return (
    element.isConnected &&
    element.getClientRects().length > 0 &&
    element.closest('[hidden]') === null &&
    getComputedStyle(element).visibility !== 'hidden'
  )
}

function isInteractive(element: HTMLElement): boolean {
  return isVisible(element) && element.closest('[inert]') === null
}

function overlayOwnerOf(target: Element): HTMLElement | null {
  const owners = getVisibleOverlays({ ignoreMatches: NON_OWNING_SURFACES, includeAriaHidden: true })
  return (
    owners.find(
      (owner) =>
        !owner.closest(SETTINGS_SEARCH_RESULTS_SELECTOR) && overlayFocusContains(owner, target)
    ) ?? null
  )
}

/** Whether `element` sits inside a popup or dialog (open or still exiting) other than Settings search. */
export function isInsideSettingsOverlay(element: Element): boolean {
  return overlayOwnerOf(element) !== null
}

/**
 * The overlay that still has custody of focus: the one holding it, a live owner, or (after an early
 * blur to body) a shared overlay still exiting that may restore focus to its trigger.
 */
function overlayInCustody(active: Element | null): HTMLElement | null {
  const focusedOwner = active && !isDocumentRoot(active) ? overlayOwnerOf(active) : null
  if (focusedOwner && !isOverlayFocusSourceDismissed(focusedOwner)) {
    return focusedOwner
  }
  const liveOwner = getOverlayFocusOwners().find(
    (owner) => !owner.closest(SETTINGS_SEARCH_RESULTS_SELECTOR)
  )
  if (liveOwner) {
    return liveOwner
  }
  if (!isDocumentRoot(active)) {
    return null
  }
  return (
    getVisibleOverlays({ ignoreMatches: NON_OWNING_SURFACES, includeAriaHidden: true }).find(
      (owner) =>
        owner.dataset.state === 'closed' &&
        isRegisteredOverlayFocusOwner(owner) &&
        !isOverlayFocusSourceDismissed(owner)
    ) ?? null
  )
}

/**
 * Places focus after Settings' compact shell changes who can hold it (drawer open/close, accepted
 * picks, parent actions, width changes). It never takes focus from a valid owner, waits out popups
 * and live destination work, and ends on success, staleness, the user's own input, or a deadline.
 */
export function createSettingsFocusSettlement(deps: SettingsFocusSettlementDeps) {
  let pending: FocusRequest | null = null

  const clearWakes = (request: FocusRequest): void => {
    for (const unsubscribe of request.wakes.splice(0)) {
      unsubscribe()
    }
  }
  const terminate = (request: FocusRequest): void => {
    clearWakes(request)
    for (const release of request.guards.splice(0)) {
      release()
    }
    if (pending === request) {
      pending = null
    }
  }
  const isLive = (request: FocusRequest): boolean =>
    pending === request && deps.isCurrent(request.token)

  const place = (request: FocusRequest): void => {
    for (const resolve of request.chain) {
      const candidate = resolve()
      if (candidate && isInteractive(candidate.element)) {
        // Focus the shell places is not the user's: tooltips on the target must not open (and eat Escape).
        candidate.element.dataset.settingsShellFocus = ''
        try {
          candidate.element.focus({ preventScroll: candidate.reveal !== true })
        } finally {
          delete candidate.element.dataset.settingsShellFocus
        }
        return
      }
    }
  }

  const waitForOverlay = (request: FocusRequest, owner: HTMLElement): void => {
    request.awaited = owner
    if (isRegisteredOverlayFocusOwner(owner)) {
      request.wakes.push(
        subscribeOverlayCloses((closed) => {
          if (!closed || closed === owner || closed.contains(owner) || owner.contains(closed)) {
            evaluate(request)
          }
        })
      )
      return
    }
    // Custom overlays emit nothing; observe until this owner is gone or hidden.
    request.wakes.push(
      subscribeOverlayFocusChanges(() => {
        if (isOverlayFocusSourceDismissed(owner)) {
          evaluate(request)
        }
      })
    )
  }

  function evaluate(request: FocusRequest): void {
    if (!isLive(request)) {
      terminate(request)
      return
    }
    clearWakes(request)
    request.awaited = null
    if (request.ready && !deps.isReady(request.ready)) {
      return
    }
    const active = document.activeElement
    // Focus inside an overlay, open or still exiting (a focused closing Discard), is never "owned".
    const custody = overlayInCustody(active)
    if (custody) {
      waitForOverlay(request, custody)
      return
    }
    if (active instanceof HTMLElement && !isDocumentRoot(active) && isInteractive(active)) {
      terminate(request)
      return
    }
    if (deps.destinationBusy()) {
      for (const watch of deps.liveWatches()) {
        request.wakes.push(watch.whenSettled(() => evaluate(request)))
      }
      deps.setProgressListener(() => evaluate(request))
      request.wakes.push(() => deps.setProgressListener(null))
      return
    }
    if (!isLive(request) || (request.ready && !deps.isReady(request.ready))) {
      terminate(request)
      return
    }
    place(request)
    terminate(request)
  }

  const installGuards = (request: FocusRequest): void => {
    const onInput = (event: Event): void => {
      const target = event.target
      // Answering the awaited overlay keeps the request; any other input is the user taking over.
      if (
        request.awaited &&
        target instanceof Element &&
        overlayFocusContains(request.awaited, target)
      ) {
        return
      }
      terminate(request)
    }
    document.addEventListener('pointerdown', onInput, true)
    document.addEventListener('keydown', onInput, true)
    const deadline = window.setTimeout(() => {
      if (isLive(request)) {
        const active = document.activeElement
        const owned =
          active instanceof HTMLElement && !isDocumentRoot(active) && isInteractive(active)
        // The backstop skips destination work that never settles, never an overlay's custody or newer focus.
        if (
          !owned &&
          !overlayInCustody(active) &&
          (!request.ready || deps.isReady(request.ready))
        ) {
          place(request)
        }
      }
      terminate(request)
    }, SETTINGS_FOCUS_DEADLINE_MS)
    request.guards.push(() => {
      document.removeEventListener('pointerdown', onInput, true)
      document.removeEventListener('keydown', onInput, true)
      window.clearTimeout(deadline)
    })
  }

  let disposed = false
  return {
    request(
      chain: SettingsFocusChain,
      options: { token: number; ready?: SettingsFocusReadiness; inLayoutEffect?: boolean }
    ): void {
      // A late continuation (an old Cancel/Discard) must not reattach guards or a timer after unmount.
      if (disposed) {
        return
      }
      // A stale token (a retired action) must not displace the current request that is still waiting.
      if (!deps.isCurrent(options.token)) {
        return
      }
      if (pending) {
        terminate(pending)
      }
      const request: FocusRequest = {
        token: options.token,
        chain,
        ready: options.ready,
        awaited: null,
        wakes: [],
        guards: []
      }
      pending = request
      installGuards(request)
      if (options.inLayoutEffect) {
        evaluate(request)
      } else {
        deps.scheduleCommit()
      }
    },
    /** Called from the shell's layout effect on every relevant commit. */
    evaluatePending(): void {
      if (pending) {
        evaluate(pending)
      }
    },
    dispose(): void {
      disposed = true
      if (pending) {
        terminate(pending)
      }
    }
  }
}

export type SettingsFocusSettlement = ReturnType<typeof createSettingsFocusSettlement>
