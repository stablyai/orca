import type { BrowserViewportScrollState } from '../../../../../shared/browser/workspaces/browser-workspace-types'
import type { BrowserGuestLookup } from '../registration/browser-guest-directory'

/** How far each page's pane can pan over a size larger than itself, as its renderer reports. */
export class BrowserViewportScroll {
  private readonly scrollStateByPageId = new Map<string, BrowserViewportScrollState>()

  constructor(private readonly guests: Pick<BrowserGuestLookup, 'rendererIdByPageId'>) {}

  forget(browserPageId: string): void {
    this.scrollStateByPageId.delete(browserPageId)
  }

  clear(): void {
    this.scrollStateByPageId.clear()
  }

  setViewportScrollState(
    browserTabId: string,
    rendererWebContentsId: number,
    state: BrowserViewportScrollState
  ): void {
    if (this.guests.rendererIdByPageId.get(browserTabId) !== rendererWebContentsId) {
      return
    }
    if (
      ![state.scrollLeft, state.scrollTop, state.maxScrollLeft, state.maxScrollTop].every(
        (value) => typeof value === 'number' && Number.isFinite(value) && value >= 0
      )
    ) {
      return
    }
    this.scrollStateByPageId.set(browserTabId, state)
  }

  recordViewportScrollDelta(browserTabId: string, deltaX: number, deltaY: number): void {
    const state = this.scrollStateByPageId.get(browserTabId)
    if (!state) {
      return
    }
    this.scrollStateByPageId.set(browserTabId, {
      ...state,
      scrollLeft: Math.min(state.maxScrollLeft, Math.max(0, state.scrollLeft + deltaX)),
      scrollTop: Math.min(state.maxScrollTop, Math.max(0, state.scrollTop + deltaY))
    })
  }

  canViewportScroll(browserTabId: string, mouse: Electron.MouseWheelInputEvent): boolean {
    const state = this.scrollStateByPageId.get(browserTabId)
    if (!state) {
      return false
    }
    const deltaX = typeof mouse.deltaX === 'number' ? mouse.deltaX : 0
    const deltaY = typeof mouse.deltaY === 'number' ? mouse.deltaY : 0
    const canScrollAxis = (delta: number, position: number, maximum: number): boolean => {
      if (delta < 0) {
        return position > 0
      }
      if (delta > 0) {
        return position < maximum
      }
      return false
    }
    return (
      canScrollAxis(deltaX, state.scrollLeft, state.maxScrollLeft) ||
      canScrollAxis(deltaY, state.scrollTop, state.maxScrollTop)
    )
  }
}
