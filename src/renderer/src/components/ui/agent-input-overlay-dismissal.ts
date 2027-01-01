import {
  isAgentInputFocusTarget,
  isAgentInputMovingFocus
} from '@/components/browser-pane/host-guest/input/agent-input-focus-guard'

const LAUNCH_CARD = '[data-agent-launch-card]'
const PLUGIN_PANEL = '[data-plugin-panel-surface]'

function isOpenLaunchCardPresent(): boolean {
  return (
    typeof document !== 'undefined' &&
    [...document.querySelectorAll(LAUNCH_CARD)].some((card) =>
      card.checkVisibility({ visibilityProperty: true })
    )
  )
}

function isPluginPanelTarget(target: EventTarget | null): boolean {
  return target instanceof Element && target.closest(PLUGIN_PANEL) !== null
}

function originalDismissTarget(event: Event): EventTarget | null {
  const target: unknown = event instanceof CustomEvent ? event.detail?.originalEvent?.target : null
  return target instanceof Element ? target : null
}

/** Agent browser input borrows focus and returns it, and a plugin panel clicked while a launch
 *  card is open may insert into that card's prompt; neither counts as the user leaving. */
export function ignoreAgentInputFocusOutside<E extends Event>(
  handler?: (event: E) => void
): (event: E) => void {
  return (event) => {
    if (event.type === 'dismissableLayer.focusOutside' && isAgentInputFocusTarget(event.target)) {
      event.preventDefault()
      return
    }
    if (
      isOpenLaunchCardPresent() &&
      (isPluginPanelTarget(event.target) || isPluginPanelTarget(originalDismissTarget(event)))
    ) {
      event.preventDefault()
      return
    }
    handler?.(event)
  }
}

/** Radix menus close on window blur with no cancellable callback; the current event tells that apart from Escape or a pick. */
export function ignoreAgentInputWindowBlur(
  setOpen: (open: boolean) => void
): (open: boolean) => void {
  return (open) => {
    const closedByWindowBlur = window.event?.type === 'blur' && window.event.target === window
    const pluginPanelFocusedForLaunchCard =
      isOpenLaunchCardPresent() &&
      (isPluginPanelTarget(document.activeElement) ||
        document.querySelector(`${PLUGIN_PANEL}:hover`) !== null)
    if (
      open ||
      !closedByWindowBlur ||
      (!isAgentInputMovingFocus() && !pluginPanelFocusedForLaunchCard)
    ) {
      setOpen(open)
    }
  }
}
