import {
  useCallback,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode
} from 'react'
import { APP_RAIL_WIDTH, selectAppRailVisible } from '../../app-rail/app-rail-layout'
import { useAppStore } from '@/store/index'
import { cn } from '@/lib/class-names'
import type { SettingsInteractionController } from './use-settings-interaction-controller'
import {
  createSettingsFocusSettlement,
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
import { buildPickChain, element, runInLayoutEffect } from './settings-shell-focus-chains'

type SettingsShellLayoutProps = {
  interactions: SettingsInteractionController
  activeSectionId: string
  /** Whether Settings opened for a deep link, which owns entry focus. */
  entryHasTarget: boolean
  sidebar: ReactNode
  header: ReactNode
  content: ReactNode
}

/**
 * The Settings shell. Wide renders today's sidebar + content row. Below 720 CSS px (any UI zoom) the
 * same sidebar becomes an overlay drawer; state stays local so the section tree never re-renders.
 */
export function SettingsShellLayout({
  interactions,
  activeSectionId,
  entryHasTarget,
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
  const railVisible = useAppStore(selectAppRailVisible)
  const setSearchQuery = useAppStore((state) => state.setSettingsSearchQuery)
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
    navDrawerRef,
    destinationProgressRef,
    searchInputRef,
    pendingNavSectionRef,
    pendingScrollTargetRef,
    pendingFocusTargetRef,
    pendingScrollTargetWatchRef,
    pendingFocusWatchRef
  } = interactions

  // One action token: new authority bumps it; an accepted action's own close keeps it.
  const tokenRef = useRef(0)
  const retiredListenersRef = useRef(new Map<number, Set<() => void>>())
  const bumpToken = useCallback((): number => {
    const retired = tokenRef.current
    tokenRef.current += 1
    const listeners = retiredListenersRef.current.get(retired)
    retiredListenersRef.current.delete(retired)
    listeners?.forEach((listener) => listener())
    return tokenRef.current
  }, [])
  const isCurrent = useCallback((token: number) => token === tokenRef.current, [])
  const onTokenRetired = useCallback((token: number, listener: () => void) => {
    if (token !== tokenRef.current) {
      listener()
      return () => {}
    }
    const listeners = retiredListenersRef.current.get(token) ?? new Set<() => void>()
    listeners.add(listener)
    retiredListenersRef.current.set(token, listeners)
    return () => {
      listeners.delete(listener)
    }
  }, [])

  // Created on first use from a callback or effect, so refs are only read when it runs.
  const settlementRef = useRef<SettingsFocusSettlement | null>(null)
  const getSettlement = useCallback((): SettingsFocusSettlement => {
    if (settlementRef.current) {
      return settlementRef.current
    }
    settlementRef.current = createSettingsFocusSettlement({
      isCurrent: (token) => token === tokenRef.current,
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
    destinationProgressRef,
    pendingFocusTargetRef,
    pendingFocusWatchRef,
    pendingNavSectionRef,
    pendingScrollTargetRef,
    pendingScrollTargetWatchRef
  ])
  const inLayoutEffectRef = useRef(false)
  const requestFocus = useCallback(
    (chain: SettingsFocusChain, options: { token: number; ready?: SettingsFocusReadiness }) =>
      getSettlement().request(chain, {
        ...options,
        inLayoutEffect: inLayoutEffectRef.current
      }),
    [getSettlement]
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
    railWidth: railVisible ? APP_RAIL_WIDTH : 0,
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
            : 'other'
  })
  const { compact, parentNarrow } = widths.state
  const open = compact && navOpen

  const openDrawer = useCallback(() => {
    const token = bumpToken()
    setNavOpen(true)
    requestFocus([() => element(searchInputRef.current), () => element(closeButtonRef.current)], {
      token,
      ready: 'drawerOpen'
    })
  }, [bumpToken, requestFocus, searchInputRef])

  const closeDrawer = useCallback(
    (reason: SettingsNavDrawerCloseReason, options?: { owner?: number }) => {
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
    [bumpToken, requestFocus, setSearchQuery]
  )

  const requestSearchFocus = useCallback(() => {
    bumpToken()
    setNavOpen(true)
    setSearchFocusRequest((count) => count + 1)
  }, [bumpToken])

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

  // Width transitions: entry, 720 crossings and the 400px parent swap, all repaired postcommit.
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
      if (!capture) {
        return
      }
      if (!compact) {
        setNavOpen(false)
      }
      const { focused, token, kind } = capture
      const active = document.activeElement
      // Repair only a lost owner: still on the hidden/unmounted control, or dropped to body/root.
      const lost =
        active === null ||
        active === document.body ||
        active === document.documentElement ||
        (active === focused &&
          !(
            focused.isConnected &&
            focused.getClientRects().length > 0 &&
            !focused.closest('[inert]')
          ))
      if (!isCurrent(token) || !focused || !lost) {
        return
      }
      if (kind === 'parent') {
        const row = document.querySelector<HTMLElement>('[data-settings-parent-action="row"]')
        const crumb = document.querySelector<HTMLElement>('[data-settings-parent-action="crumb"]')
        const counterpart = compact && parentNarrow ? element(row, true) : element(crumb)
        requestFocus([() => counterpart, ...pickChain()], { token })
        return
      }
      if (compact && kind === 'aside') {
        const query = useAppStore.getState().settingsSearchInputQuery
        if (focused === searchInputRef.current && query.trim() !== '') {
          setNavOpen(true)
          return
        }
        if (query !== '') {
          setSearchQuery('')
        }
        requestFocus([() => element(toggleRef.current)], { token })
        return
      }
      if (!compact && kind === 'toggle') {
        requestFocus(
          [
            () => element(document.querySelector<HTMLElement>('aside [aria-current="page"]')),
            () => element(searchInputRef.current)
          ],
          { token }
        )
      }
    })
    // Width changes only; the capture carries the pre-change focus owner.
  }, [compact, parentNarrow]) // eslint-disable-line react-hooks/exhaustive-deps

  // Requests made outside a layout effect are evaluated after the commit they scheduled.
  useLayoutEffect(() => {
    getSettlement().evaluatePending()
  }, [getSettlement, settleTick, navOpen, compact, parentNarrow])

  useLayoutEffect(() => () => getSettlement().dispose(), [getSettlement])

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
        data-settings-nav-open={open ? '' : undefined}
      >
        {sidebar}
        <div
          ref={contentColumnRef}
          className="flex min-h-0 min-w-0 flex-1 flex-col"
          data-settings-content-column=""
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
