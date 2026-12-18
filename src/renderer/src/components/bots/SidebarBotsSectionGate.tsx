import React, { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { lazyWithPreload } from '@/app-shell/startup/lazy-with-retry'
import { LoadingMarker } from '@/components/sidebar/SidebarLoadingStatus'
import { useBots } from '@/lib/bot-catalog'
import { useBotGroups } from '@/lib/bot-group-list'
import { useKnownNoBot } from '@/lib/bot-known-no-bot'
import { useSharedBotRequests } from '@/runtime/hosts/shared-bot-hosts/shared-bot-host-catalog'
import { appStoreActions } from '@/store/actions'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { BOTS_GROUP_KEY } from '../../../../shared/sidebar-list/sections/group-keys'
import type { SidebarBotsSectionProps } from './SidebarBotsSection'
import { SidebarBotsEmptySection } from './SidebarBotsEmptySection'

// Set while this profile lists anything in Bots, so a later launch loads the full section at once.
const LISTED_HINT_KEY = 'orca.bots.sidebarListed.v1'

function readListedHint(): boolean {
  try {
    return localStorage.getItem(LISTED_HINT_KEY) === '1'
  } catch {
    return false
  }
}

function writeListedHint(listed: boolean): void {
  try {
    if (listed) {
      localStorage.setItem(LISTED_HINT_KEY, '1')
    } else {
      localStorage.removeItem(LISTED_HINT_KEY)
    }
  } catch {
    // Storage unavailable: each launch starts from the empty section.
  }
}

const Full = lazyWithPreload(
  () =>
    import('./SidebarBotsSectionContent').then((module) => ({
      default: module.SidebarBotsSectionContent
    })),
  { reloadKey: 'sidebar-bots-section-content' }
)

// Already lazy inside; this keeps its wrapper out of the empty section's chunk too.
const CreationDialog = lazyWithPreload(
  () => import('./lazy-bot-dialogs').then((module) => ({ default: module.LazyBotCreationDialog })),
  { reloadKey: 'lazy-bot-dialogs' }
)

const FolderDialogs = lazyWithPreload(
  () => import('./BotFolderDialogs').then((module) => ({ default: module.BotFolderDialogs })),
  { reloadKey: 'bot-folder-dialogs' }
)

if (readListedHint()) {
  Full.preload()
}

const preloadOnIntent = (): void => {
  Full.preload()
  CreationDialog.preload()
}

function getFocusedBotsHeaderSelector(): string | null {
  const active = document.activeElement
  if (!(active instanceof HTMLElement)) {
    return null
  }
  const header = active.closest('[data-sidebar-section-header="bots"]')
  if (!header) {
    return null
  }
  // Check aria-haspopup first because Radix menu triggers also carry aria-expanded.
  if (active.hasAttribute('aria-haspopup')) {
    return '[data-sidebar-section-header="bots"] button[aria-haspopup="menu"]'
  }
  if (active.hasAttribute('aria-expanded')) {
    return '[data-sidebar-section-header="bots"] button[aria-expanded]:not([aria-haspopup])'
  }
  return null
}

/**
 * The main sidebar's Bots section. With nothing listed it renders the light empty section; the full
 * list (rows, search, drag, folded preview) loads once a bot, group or share request exists, the
 * section folds, or the pointer or focus reaches it.
 */
export function SidebarBotsSectionGate({
  sidebarOpen = true,
  ...props
}: SidebarBotsSectionProps & { sidebarOpen?: boolean }): React.JSX.Element {
  const botCount = useBots().length
  const groupCount = useBotGroups().length
  const requestCount = useSharedBotRequests().length
  const hasFolders = useAppStoreKey('botSidebarFolders', (state) => state.folders.length > 0)
  const listed = botCount > 0 || groupCount > 0 || requestCount > 0 || hasFolders
  const knownEmpty = useKnownNoBot(!listed) && !listed
  const collapsed = useAppStoreKey('collapsedGroups', (groups) => groups.has(BOTS_GROUP_KEY))
  // Sticky: the full section owns its dialogs and menus, so it never unmounts back to the light one.
  const [startedEmpty] = useState(
    () => !Full.isLoaded() && !readListedHint() && !listed && !collapsed
  )
  const [full, setFull] = useState(!startedEmpty)
  const [creation, setCreation] = useState<'new' | 'import' | null>(null)
  const [newFolderOpen, setNewFolderOpen] = useState(false)
  const [newMenuOpen, setNewMenuOpen] = useState(false)
  const mountedRef = useRef(true)
  const sidebarOpenRef = useRef(sidebarOpen)
  const foldPendingRef = useRef(false)
  const menuHeldSwapRef = useRef(false)
  const restoreFocusSelectorRef = useRef<string | null>(null)

  useEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
    }
  }, [])

  useLayoutEffect(() => {
    sidebarOpenRef.current = sidebarOpen
  }, [sidebarOpen])

  const captureHeaderFocus = (restoreMenuTriggerOnMenuClose = false): void => {
    const selector = getFocusedBotsHeaderSelector()
    if (selector) {
      restoreFocusSelectorRef.current = selector
      return
    }
    if (!restoreMenuTriggerOnMenuClose) {
      return
    }
    const active = document.activeElement
    // On Escape or neutral outside-click, Radix still holds focus in the portaled menu (or body) until its unmount tick; restore focus to the new + trigger instead of letting it drop to body.
    if (
      active === null ||
      active === document.body ||
      (active instanceof HTMLElement &&
        active.closest('[role="menu"], [data-radix-menu-content]') !== null)
    ) {
      restoreFocusSelectorRef.current =
        '[data-sidebar-section-header="bots"] button[aria-haspopup="menu"]'
    }
  }

  useEffect(() => {
    if (full || (!listed && !collapsed)) {
      return
    }
    // Keep the light section mounted while its + menu is open so an async arrival never tears it down.
    if (newMenuOpen) {
      menuHeldSwapRef.current = true
      Full.preload()
      return
    }
    const restoreMenuTrigger = menuHeldSwapRef.current && creation === null && !newFolderOpen
    menuHeldSwapRef.current = false
    if (Full.isLoaded()) {
      captureHeaderFocus(restoreMenuTrigger)
      setFull(true)
      return
    }
    let cancelled = false
    void Full.load(() => !cancelled && sidebarOpenRef.current).then(
      () => {
        if (!cancelled) {
          captureHeaderFocus(restoreMenuTrigger)
          setFull(true)
        }
      },
      () => {
        if (!cancelled) {
          setFull(true)
        }
      }
    )
    return () => {
      cancelled = true
    }
  }, [collapsed, creation, full, listed, newFolderOpen, newMenuOpen])

  useLayoutEffect(() => {
    if (!full) {
      return
    }
    const selector = restoreFocusSelectorRef.current
    if (!selector) {
      return
    }
    restoreFocusSelectorRef.current = null
    const nextControl = document.querySelector<HTMLElement>(selector)
    if (nextControl && document.activeElement !== nextControl) {
      nextControl.focus({ preventScroll: true })
    }
  }, [full])

  useEffect(() => {
    if (listed || knownEmpty) {
      writeListedHint(listed)
    }
  }, [listed, knownEmpty])

  // Warm folds commit inside the fold's view transition; cold folds wait for the full section's chunk first.
  const toggleFold = (): void => {
    if (Full.isLoaded()) {
      captureHeaderFocus()
      setFull(true)
      appStoreActions.toggleCollapsedGroup(BOTS_GROUP_KEY)
      return
    }
    if (foldPendingRef.current) {
      return
    }
    foldPendingRef.current = true
    void Full.load(() => mountedRef.current && sidebarOpenRef.current).then(
      () => {
        foldPendingRef.current = false
        if (!mountedRef.current) {
          return
        }
        captureHeaderFocus()
        setFull(true)
        appStoreActions.toggleCollapsedGroup(BOTS_GROUP_KEY)
      },
      () => {
        foldPendingRef.current = false
        if (mountedRef.current) {
          setFull(true)
        }
      }
    )
  }
  const empty = (
    <SidebarBotsEmptySection
      reorderable={props.reorderable ?? false}
      newMenuOpen={newMenuOpen}
      onNewMenuOpenChange={setNewMenuOpen}
      onToggleFold={toggleFold}
      onNewBot={() => setCreation('new')}
      onImport={() => setCreation('import')}
      onNewFolder={() => {
        setNewMenuOpen(false)
        setNewFolderOpen(true)
      }}
      onIntent={preloadOnIntent}
    />
  )
  return (
    <>
      {full ? (
        <Full.WithFallback
          {...props}
          sidebarOpen={sidebarOpen}
          recoveryEnabled={sidebarOpen}
          // The light section stays up while the full one loads, so a first bot never blanks the header.
          fallback={startedEmpty ? empty : <LoadingMarker active={sidebarOpen} />}
        />
      ) : (
        empty
      )}
      {/* Outside the swap: creating the first bot switches sections while this dialog is still open. */}
      {creation ? (
        <CreationDialog.WithFallback
          fallback={null}
          mode={creation}
          onClose={() => setCreation(null)}
          onCreated={props.onOpenBot}
          onImport={() => setCreation('import')}
        />
      ) : null}
      {newFolderOpen ? (
        <FolderDialogs.WithFallback
          fallback={null}
          state={{ type: 'create', parentId: null }}
          onClose={() => setNewFolderOpen(false)}
        />
      ) : null}
    </>
  )
}
