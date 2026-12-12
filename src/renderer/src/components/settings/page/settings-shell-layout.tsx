import {
  useCallback,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode
} from 'react'
import { selectAppRailWidth } from '../../app-rail/app-rail-layout'
import { useAppStore } from '@/store/index'
import { appStoreActions } from '@/store/actions'
import { cn } from '@/lib/class-names'
import type { SettingsInteractionController } from './use-settings-interaction-controller'
import {
  createSettingsFocusSettlement,
  isInsideSettingsOverlay,
  type SettingsFocusSettlement
} from './settings-focus-settlement'
import type { SettingsDeepLinkTargetWatch } from '../navigation/settings-deep-link-target-watcher'
import {
  SettingsNavDrawerContext,
  type SettingsNavDrawerContextValue
} from './settings-nav-drawer-context'
import type {
  SettingsFocusChain,
  SettingsFocusReadiness,
  SettingsNavDrawerCloseReason,
  SettingsNavDrawerHandle
} from './settings-nav-drawer-handle'
import { useSettingsShellWidths } from './use-settings-shell-widths'
import { useSettingsActionToken } from './use-settings-action-token'
import { repairSettingsShellCrossing } from './settings-shell-crossing-repair'
import { useSettingsSubPageEntry } from './use-settings-sub-page-entry'
import { useSettingsCompactRootAttribute } from './use-settings-compact-root-attribute'
import { buildPickChain, element, runInLayoutEffect } from './settings-shell-focus-chains'

type SettingsShellLayoutProps = {
  interactions: SettingsInteractionController
  activeSectionId: string
  /** Whether Settings opened for a deep link, which owns entry focus. */
  entryHasTarget: boolean
  /** The open sub-page's identity (not its title), or null on a section's own page. */
  subPageKey: string | null
  sidebar: ReactNode
  header: ReactNode
  content: ReactNode
}

/**
 * The Settings shell. Wide renders today's sidebar + content row. Below 800 CSS px (any UI zoom) the
 * same sidebar becomes an overlay drawer; state stays local so the section tree never re-renders.
 */
export function SettingsShellLayout({
  interactions,
  activeSectionId,
  entryHasTarget,
  subPageKey,
  sidebar,
  header,
  content
}: SettingsShellLayoutProps): React.JSX.Element {
  const drawerId = useId()
  const rootRef = useRef<HTMLDivElement | null>(null)
  const contentColumnRef = useRef<HTMLDivElement | null>(null)
  const toggleRef = useRef<HTMLButtonElement | null>(null)
  const closeButtonRef = useRef<HTMLButtonElement | null>(null)
  const [navOpen, setNavOpen] = useState(false)
  const [settleTick, setSettleTick] = useState(0)
  const [searchFocusRequest, setSearchFocusRequest] = useState(0)
  const railWidth = useAppStore(selectAppRailWidth)
  const setSearchQuery = appStoreActions.setSettingsSearchQuery
  const activeSectionRef = useRef(activeSectionId)
  useLayoutEffect(() => {
    activeSectionRef.current = activeSectionId
  }, [activeSectionId])
  const setToggleNode = useCallback((node: HTMLButtonElement | null) => {
    toggleRef.current = node
  }, [])
  const setCloseButtonNode = useCallback((node: HTMLButtonElement | null) => {
    closeButtonRef.current = node
  }, [])
  const {
    setSettingsRootNode,
    contentScrollRef,
    navDrawerRef,
    destinationProgressRef,
    searchInputRef,
    pendingNavSectionRef,
    pendingScrollTargetRef,
    pendingFocusTargetRef,
    pendingScrollTargetWatchRef,
    pendingFocusWatchRef
  } = interactions

  const { tokenRef, disposedRef, bumpToken, isCurrent, onTokenRetired } = useSettingsActionToken()

  // Created on first use from a callback or effect, so refs are only read when it runs.
  const settlementRef = useRef<SettingsFocusSettlement | null>(null)
  const getSettlement = useCallback((): SettingsFocusSettlement => {
    if (settlementRef.current) {
      return settlementRef.current
    }
    settlementRef.current = createSettingsFocusSettlement({
      isCurrent,
      isReady: (readiness: SettingsFocusReadiness) => {
        const open = rootRef.current?.hasAttribute('data-settings-nav-open') === true
        if (readiness === 'drawerOpen') {
          return open
        }
        if (readiness === 'drawerClosed') {
          return !open
        }
        return contentColumnRef.current?.inert !== true
      },
      destinationBusy: () =>
        pendingNavSectionRef.current !== null ||
        pendingScrollTargetRef.current !== null ||
        pendingFocusTargetRef.current !== null ||
        pendingScrollTargetWatchRef.current?.isActive() === true ||
        pendingFocusWatchRef.current?.isActive() === true,
      liveWatches: () =>
        [pendingScrollTargetWatchRef.current, pendingFocusWatchRef.current].filter(
          (watch): watch is SettingsDeepLinkTargetWatch => watch?.isActive() === true
        ),
      setProgressListener: (listener) => {
        destinationProgressRef.current = listener
      },
      scheduleCommit: () => setSettleTick((tick) => tick + 1)
    })
    return settlementRef.current
  }, [
    isCurrent,
    destinationProgressRef,
    pendingFocusTargetRef,
    pendingFocusWatchRef,
    pendingNavSectionRef,
    pendingScrollTargetRef,
    pendingScrollTargetWatchRef
  ])
  const inLayoutEffectRef = useRef(false)
  const requestFocus = useCallback(
    (chain: SettingsFocusChain, options: { token: number; ready?: SettingsFocusReadiness }) => {
      if (disposedRef.current) {
        return
      }
      getSettlement().request(chain, {
        ...options,
        inLayoutEffect: inLayoutEffectRef.current
      })
    },
    [disposedRef, getSettlement]
  )

  const pickChain = useCallback(
    (): SettingsFocusChain =>
      buildPickChain(
        () => activeSectionRef.current,
        () => toggleRef.current
      ),
    []
  )

  const widths = useSettingsShellWidths({
    railWidth,
    onBeforeChange: (next, current) => {
      if (next.compact !== current.compact) {
        bumpToken()
      }
    },
    currentToken: () => tokenRef.current,
    // Classified before the commit: the focused node may unmount or move with the width change.
    describeFocus: (focused) =>
      focused.closest('[data-settings-parent-action]')
        ? 'parent'
        : focused === toggleRef.current
          ? 'toggle'
          : focused.closest('.settings-view-shell > aside')
            ? 'aside'
            : isInsideSettingsOverlay(focused)
              ? 'overlay'
              : 'other'
  })
  const { compact, parentNarrow } = widths.state
  useSettingsCompactRootAttribute(compact)
  const open = compact && navOpen

  const openDrawer = useCallback(() => {
    if (disposedRef.current) {
      return
    }
    const token = bumpToken()
    setNavOpen(true)
    requestFocus([() => element(searchInputRef.current), () => element(closeButtonRef.current)], {
      token,
      ready: 'drawerOpen'
    })
  }, [bumpToken, disposedRef, requestFocus, searchInputRef])

  const closeDrawer = useCallback(
    (reason: SettingsNavDrawerCloseReason, options?: { owner?: number }) => {
      if (disposedRef.current) {
        return
      }
      const ownsClose = options?.owner !== undefined && options.owner === tokenRef.current
      const token = ownsClose ? tokenRef.current : bumpToken()
      // Every compact close clears the sidebar's typed query, so no hidden search filters the page.
      setSearchQuery('')
      setNavOpen(false)
      if (reason === 'escape' || reason === 'close' || reason === 'scrim') {
        requestFocus([() => element(toggleRef.current)], {
          token,
          ready: 'drawerClosed'
        })
      }
    },
    [bumpToken, disposedRef, requestFocus, setSearchQuery, tokenRef]
  )

  const requestSearchFocus = useCallback(() => {
    if (disposedRef.current) {
      return
    }
    bumpToken()
    setNavOpen(true)
    setSearchFocusRequest((count) => count + 1)
  }, [bumpToken, disposedRef])

  // Every press, including repeats while open, focuses and selects after inert has dropped.
  useLayoutEffect(() => {
    if (searchFocusRequest === 0) {
      return
    }
    const input = searchInputRef.current
    input?.focus()
    input?.select()
  }, [searchFocusRequest, searchInputRef])

  const compactRef = useRef(compact)
  const openRef = useRef(open)
  useLayoutEffect(() => {
    compactRef.current = compact
    openRef.current = open
  }, [compact, open])
  useLayoutEffect(() => {
    const handle: SettingsNavDrawerHandle = {
      isCompact: () => compactRef.current,
      isOpen: () => openRef.current,
      beginAction: bumpToken,
      isCurrent,
      onTokenRetired,
      close: closeDrawer,
      requestSearchFocus,
      requestFocus,
      pickChain
    }
    navDrawerRef.current = handle
    return () => {
      if (navDrawerRef.current === handle) {
        navDrawerRef.current = null
      }
    }
  }, [
    bumpToken,
    closeDrawer,
    isCurrent,
    navDrawerRef,
    onTokenRetired,
    pickChain,
    requestFocus,
    requestSearchFocus
  ])

  // Width transitions: entry, compact crossings and the 400px parent swap, all repaired postcommit.
  const enteredRef = useRef(false)
  useLayoutEffect(() => {
    runInLayoutEffect(inLayoutEffectRef, () => {
      const capture = widths.takeCapture()
      if (!enteredRef.current) {
        enteredRef.current = true
        if (compact && !entryHasTarget) {
          requestFocus([() => element(toggleRef.current)], {
            token: bumpToken()
          })
        }
        return
      }
      // Wide never keeps a drawer open, so re-entering compact starts closed, captured owner or not.
      if (!compact) {
        setNavOpen(false)
      }
      if (!capture) {
        return
      }
      repairSettingsShellCrossing(capture, {
        compact,
        parentNarrow,
        root: rootRef.current,
        toggle: toggleRef.current,
        searchInput: searchInputRef.current,
        isCurrent,
        requestFocus,
        pickChain,
        setNavOpen,
        setSearchQuery
      })
    })
    // Width changes only; the capture carries the pre-change focus owner.
  }, [compact, parentNarrow]) // eslint-disable-line react-hooks/exhaustive-deps

  useSettingsSubPageEntry({
    subPageKey,
    compact,
    rootRef,
    contentScrollRef,
    hasPendingTarget: () =>
      pendingScrollTargetRef.current !== null || pendingFocusTargetRef.current !== null,
    inLayoutEffectRef,
    requestFocus,
    pickChain,
    bumpToken
  })

  // Requests made outside a layout effect are evaluated after the commit they scheduled.
  useLayoutEffect(() => {
    getSettlement().evaluatePending()
  }, [getSettlement, settleTick, navOpen, compact, parentNarrow])

  // Unmount ends the visit: retire the current action (its open prompt closes as Cancel), then fence
  // the settlement so no late continuation can reattach guards or a timer. A remount starts fresh.
  useLayoutEffect(() => {
    disposedRef.current = false
    return () => {
      disposedRef.current = true
      settlementRef.current?.dispose()
      settlementRef.current = null
      bumpToken()
    }
  }, [bumpToken, disposedRef])

  const setRoot = useCallback(
    (node: HTMLDivElement | null) => {
      rootRef.current = node
      setSettingsRootNode(node)
    },
    [setSettingsRootNode]
  )

  const contextValue = useMemo<SettingsNavDrawerContextValue>(
    () => ({
      compact,
      open,
      parentNarrow: compact && parentNarrow,
      drawerId,
      setToggleNode,
      setCloseButtonNode,
      openDrawer,
      closeDrawer,
      beginAction: bumpToken,
      isCurrent,
      onTokenRetired,
      requestFocus,
      pickChain
    }),
    [
      compact,
      open,
      parentNarrow,
      drawerId,
      setToggleNode,
      setCloseButtonNode,
      openDrawer,
      closeDrawer,
      bumpToken,
      isCurrent,
      onTokenRetired,
      requestFocus,
      pickChain
    ]
  )

  return (
    <SettingsNavDrawerContext value={contextValue}>
      <div
        ref={setRoot}
        className={cn(
          'settings-view-shell group/settings-shell flex min-h-0 flex-1 overflow-hidden bg-background',
          compact && 'relative'
        )}
        data-compact={compact ? '' : undefined}
        data-settings-rail-hidden={railWidth === 0 ? '' : undefined}
        data-settings-nav-open={open ? '' : undefined}
      >
        {sidebar}
        <div
          ref={contentColumnRef}
          className="flex min-h-0 min-w-0 flex-1 flex-col"
          data-settings-content-column=""
          data-settings-card=""
          data-parent-narrow={compact && parentNarrow ? '' : undefined}
          inert={open || undefined}
        >
          {header}
          {content}
        </div>
        {open ? (
          <div
            aria-hidden="true"
            className="absolute inset-0 z-10 bg-black/40"
            onClick={() => closeDrawer('scrim')}
          />
        ) : null}
      </div>
    </SettingsNavDrawerContext>
  )
}
