import { useEffect, useState } from 'react'
import { ArrowLeft, ArrowRight } from 'lucide-react'
import { cn } from '@/lib/class-names'
import { usePrefersReducedMotion } from '@/hooks/theme/usePrefersReducedMotion'
import { useAppStore } from '@/store'
import { webviewRegistry } from '@/components/browser-pane/host-guest/webview-registry'
import { isModalBackdropShown } from '@/lib/overlay-interaction/visible-overlay'
import { selectWorktreeCreationSurfaceShown } from '@/lib/workspace/creation/worktree-creation-surface'
import {
  canGoBackWorktreeHistory,
  canGoForwardWorktreeHistory
} from '@/store/slices/ui/workspace-navigation-history'
import {
  selectFolderWorkspaces,
  selectWorktreesByRepo
} from '@/store/workspaces/catalog/workspace-record-fields'
import { isPairedWebClientWindow } from '@/app-shell/chrome/desktop-window-chrome'
import { isMac } from './app-window-chrome'
import { canNavigateWorktreeHistory } from './titlebar-worktree-history-controls'
import {
  BOT_ITEM_PANE_ATTRIBUTE,
  REMOTE_BROWSER_PAGE_ID_ATTRIBUTE
} from '../../../../shared/history-swipe/history-swipe-surface-targets'
import type {
  HistorySwipeAvailability,
  HistorySwipeDirection,
  HistorySwipeIndicatorState
} from '../../../../shared/history-swipe/history-swipe-gesture'

const HIDE_MS = 180
const isMacDesktop = isMac && !isPairedWebClientWindow()

type Bounds = { left: number; top: number; width: number; height: number }
type Shown = HistorySwipeIndicatorState & { bounds: Bounds; tracking: boolean }

function readBounds(browserPageId: string | null, botItemPaneId?: string | null): Bounds {
  const target = browserPageId
    ? (webviewRegistry.get(browserPageId) ??
      document.querySelector(
        `[${REMOTE_BROWSER_PAGE_ID_ATTRIBUTE}="${CSS.escape(browserPageId)}"]`
      ))
    : botItemPaneId
      ? (document.querySelector(`[${BOT_ITEM_PANE_ATTRIBUTE}="${CSS.escape(botItemPaneId)}"]`) ??
        document.querySelector('[data-app-page-column]'))
      : document.querySelector('[data-app-page-column]')
  const rect = target?.getBoundingClientRect()
  if (rect && rect.width > 0 && rect.height > 0) {
    return { left: rect.left, top: rect.top, width: rect.width, height: rect.height }
  }
  return { left: 0, top: 0, width: window.innerWidth, height: window.innerHeight }
}

function getAppHistoryAvailability(state = useAppStore.getState()): HistorySwipeAvailability {
  if (selectWorktreeCreationSurfaceShown(state) || !canNavigateWorktreeHistory(state)) {
    return { back: false, forward: false }
  }
  return {
    back: canGoBackWorktreeHistory(state),
    forward: canGoForwardWorktreeHistory(state)
  }
}

function didAvailabilityInputsChange(
  next: ReturnType<typeof useAppStore.getState>,
  prev: ReturnType<typeof useAppStore.getState>
): boolean {
  return (
    next.activeView !== prev.activeView ||
    next.activeModal !== prev.activeModal ||
    next.activePendingCreationId !== prev.activePendingCreationId ||
    next.pendingWorktreeCreations !== prev.pendingWorktreeCreations ||
    next.worktreeNavHistory !== prev.worktreeNavHistory ||
    next.worktreeNavHistoryIndex !== prev.worktreeNavHistoryIndex ||
    selectWorktreesByRepo(next) !== selectWorktreesByRepo(prev) ||
    selectFolderWorkspaces(next) !== selectFolderWorkspaces(prev)
  )
}

function MacHistorySwipeIndicator(): React.JSX.Element | null {
  const [shown, setShown] = useState<Shown | null>(null)
  const reducedMotion = usePrefersReducedMotion()

  useEffect(() => {
    let hideTimer: number | null = null
    let isTracking = false
    let appDirection: HistorySwipeDirection | null = null
    let last: HistorySwipeAvailability | null = null
    const clearHideTimer = (): void => {
      if (hideTimer !== null) {
        window.clearTimeout(hideTimer)
        hideTimer = null
      }
    }
    const hide = (): void => {
      if (!isTracking) {
        return
      }
      isTracking = false
      appDirection = null
      clearHideTimer()
      setShown((current) => (current ? { ...current, tracking: false } : null))
      hideTimer = window.setTimeout(() => {
        hideTimer = null
        setShown((current) => (current && !current.tracking ? null : current))
      }, HIDE_MS)
    }
    const sync = (state = useAppStore.getState()): void => {
      const next = getAppHistoryAvailability(state)
      // Why: history can become unavailable mid-swipe with no further samples to hide the arrow.
      if (appDirection && !next[appDirection]) {
        hide()
      }
      if (last && last.back === next.back && last.forward === next.forward) {
        return
      }
      last = next
      window.api.ui.setHistorySwipeAvailability(next)
    }
    sync()
    const unsubscribeStore = useAppStore.subscribe((state, prev) => {
      if (didAvailabilityInputsChange(state, prev)) {
        sync(state)
      }
    })
    const unsubscribe = window.api.ui.onHistorySwipe((indicator) => {
      if (!indicator) {
        hide()
        return
      }
      const isBotItemTarget = Boolean(indicator.botItemPaneId)
      if (isBotItemTarget && isModalBackdropShown()) {
        hide()
        return
      }
      // Why: main checks page history; Orca's own history lives here, so an arrow never promises a no-op.
      if (
        indicator.browserPageId === null &&
        !isBotItemTarget &&
        !getAppHistoryAvailability()[indicator.direction]
      ) {
        hide()
        return
      }
      clearHideTimer()
      isTracking = true
      appDirection =
        indicator.browserPageId === null && !isBotItemTarget ? indicator.direction : null
      setShown((current) => ({
        ...indicator,
        bounds:
          current?.tracking &&
          current.browserPageId === indicator.browserPageId &&
          current.botItemPaneId === indicator.botItemPaneId
            ? current.bounds
            : readBounds(indicator.browserPageId, indicator.botItemPaneId),
        tracking: true
      }))
    })
    return () => {
      clearHideTimer()
      unsubscribeStore()
      unsubscribe()
    }
  }, [])

  if (!shown) {
    return null
  }
  const { direction, progress, bounds, tracking } = shown
  const armed = progress >= 1
  const clamped = Math.min(1, progress)
  const overscroll = 12 * (1 - Math.exp(-Math.max(0, progress - 1) * 1.6))
  const sign = direction === 'back' ? 1 : -1
  const Icon = direction === 'back' ? ArrowLeft : ArrowRight
  const x = reducedMotion
    ? `${sign * 12}px`
    : tracking
      ? `calc(${sign * (clamped - 1) * 100}% + ${sign * (clamped * 12 + overscroll)}px)`
      : armed
        ? `${sign * (20 + overscroll)}px`
        : `${-sign * 100}%`
  const scale = reducedMotion
    ? 1
    : tracking
      ? armed
        ? 1.06
        : 0.85 + 0.15 * clamped
      : armed
        ? 0.88
        : 0.85
  const opacity = !tracking ? 0 : reducedMotion ? (clamped > 0 ? 0.25 + 0.75 * clamped : 0) : 1
  return (
    <div
      aria-hidden="true"
      className="pointer-events-none fixed z-50 overflow-hidden"
      style={bounds}
    >
      <div
        className={cn(
          'absolute top-1/2 flex size-9 items-center justify-center rounded-full border shadow-notice',
          direction === 'back' ? 'left-0 origin-left' : 'right-0 origin-right',
          armed
            ? 'border-primary bg-primary text-primary-foreground'
            : 'border-(--notice-border) bg-(--notice-surface) text-popover-foreground',
          reducedMotion
            ? tracking
              ? 'transition-[background-color,border-color,color] duration-150 ease-out'
              : 'transition-opacity duration-150 ease-out'
            : tracking
              ? 'transition-[background-color,border-color,color,scale] duration-150 ease-out'
              : 'transition-[opacity,transform,scale] duration-150 ease-out'
        )}
        style={{
          transform: `translate3d(${x}, -50%, 0)`,
          scale,
          opacity
        }}
      >
        <Icon className={cn('size-4', armed ? 'opacity-100' : 'opacity-70')} />
      </div>
    </div>
  )
}

/** Safari-style back/forward arrow that follows a two-finger swipe (macOS desktop only). */
export function HistorySwipeIndicator(): React.JSX.Element | null {
  return isMacDesktop ? <MacHistorySwipeIndicator /> : null
}
