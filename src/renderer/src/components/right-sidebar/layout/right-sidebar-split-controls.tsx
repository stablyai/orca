import React, { useCallback, useEffect, useRef, useState } from 'react'
import { SplitSquareVertical } from 'lucide-react'
import {
  closestCenter,
  pointerWithin,
  type CollisionDetection,
  type DragEndEvent
} from '@dnd-kit/core'
import type { ActiveRightSidebarTab } from '../../../../../shared/ui-chrome/ui-chrome-types'
import { cn } from '@/lib/class-names'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { useTranslate } from '@/i18n/use-translate'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { useShortcutLabel } from '@/lib/keyboard/useShortcutLabel'
import { SidebarToggleIcon } from '@/components/icons/SidebarToggleIcon'
import { keepPaneFocusPressProps } from '@/lib/overlay-interaction/focus-keeping-press'
import { acquireWebviewsDragPassthrough } from '../../browser-pane/host-guest/drag/webview-drag-passthrough'
import { useCancelVaultSearchFocusOnPress } from '../ai-vault/use-cancel-vault-search-focus-on-press'
import type { ActivityBarItem } from '../activity-bar/activity-bar-buttons'
import { parseRightSidebarSplitDropId } from './right-sidebar-split-drop-zones'
import { pickDefaultSecondaryTab, resolveRightSidebarSplitDrop } from './right-sidebar-split-state'

// Tracked across unmounts so a route request fired while the lazy sidebar was closed still focuses vault search on first mount.
let seenVaultFocusRouteRequestId = 0

export function useRightSidebarVaultFocus({
  rightSidebarOpen,
  creatingWorktree,
  effectiveTab,
  secondaryEffectiveTab
}: {
  rightSidebarOpen: boolean
  creatingWorktree: boolean
  effectiveTab: ActiveRightSidebarTab
  secondaryEffectiveTab: ActiveRightSidebarTab | null
}) {
  const routeRequestId = useAppStoreKey('rightSidebarRouteRequestId')
  const routeFocusesVaultSearch = useAppStoreKey('rightSidebarRouteFocusesVaultSearch')
  const settingsFocusRequested = useAppStoreKey('aiVaultSearchFocusRequested')
  const lastRouteRequestId = useRef(seenVaultFocusRouteRequestId)
  const [focusVaultSearch, setFocusVaultSearch] = useState(false)

  useEffect(() => {
    const vaultVisible = effectiveTab === 'vault' || secondaryEffectiveTab === 'vault'
    if (lastRouteRequestId.current === routeRequestId) {
      if (!rightSidebarOpen || creatingWorktree || !vaultVisible) {
        setFocusVaultSearch(false)
      }
      return
    }
    lastRouteRequestId.current = routeRequestId
    seenVaultFocusRouteRequestId = routeRequestId
    setFocusVaultSearch(
      routeFocusesVaultSearch &&
        rightSidebarOpen &&
        !creatingWorktree &&
        vaultVisible &&
        !settingsFocusRequested
    )
  }, [
    routeRequestId,
    rightSidebarOpen,
    effectiveTab,
    secondaryEffectiveTab,
    creatingWorktree,
    settingsFocusRequested,
    routeFocusesVaultSearch
  ])

  useCancelVaultSearchFocusOnPress(focusVaultSearch, setFocusVaultSearch)
  return {
    focusVaultSearch,
    clearVaultSearchFocus: useCallback(() => setFocusVaultSearch(false), [])
  }
}

export function RightSidebarCloseButton({
  rightSidebarOpen,
  onToggle
}: {
  rightSidebarOpen: boolean
  onToggle: () => void
}): React.JSX.Element | null {
  const t = useTranslate()
  const rightSidebarShortcut = useShortcutLabel('sidebar.right.toggle')
  if (!rightSidebarOpen) {
    return null
  }
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <button
          type="button"
          className="sidebar-toggle mr-1"
          onClick={onToggle}
          {...keepPaneFocusPressProps}
          aria-label={t('auto.components.right.sidebar.index.e8e2e4ce74', 'Toggle right sidebar')}
        >
          <SidebarToggleIcon side="right" size={16} />
        </button>
      </TooltipTrigger>
      <TooltipContent side="bottom" sideOffset={6}>
        {t('auto.components.right.sidebar.index.9fffaf17c1', 'Toggle right sidebar ({{value0}})', {
          value0: rightSidebarShortcut
        })}
      </TooltipContent>
    </Tooltip>
  )
}

export const splitAwareCollisionDetection: CollisionDetection = (args) => {
  const pointerHits = pointerWithin(args)
  const splitHit = pointerHits.find(
    (collision) => parseRightSidebarSplitDropId(String(collision.id)) !== null
  )
  if (splitHit) {
    return [splitHit]
  }
  const stripContainers = args.droppableContainers.filter(
    (container) => parseRightSidebarSplitDropId(String(container.id)) === null
  )
  return closestCenter({ ...args, droppableContainers: stripContainers })
}

export function useRightSidebarSplitDrag({
  canSplit,
  visibleItems,
  effectiveTab,
  secondaryEffectiveTab,
  setRightSidebarSplitTabs,
  onStripReorder
}: {
  canSplit: boolean
  visibleItems: ActivityBarItem[]
  effectiveTab: ActiveRightSidebarTab
  secondaryEffectiveTab: ActiveRightSidebarTab | null
  setRightSidebarSplitTabs: (
    primaryTab: ActiveRightSidebarTab,
    secondaryTab: ActiveRightSidebarTab | null
  ) => void
  onStripReorder: (activeId: string, overId: string) => void
}) {
  const [activeDragTab, setActiveDragTab] = useState<ActiveRightSidebarTab | null>(null)
  const passthroughRef = useRef<(() => void) | null>(null)

  const finishDrag = useCallback(() => {
    setActiveDragTab(null)
    passthroughRef.current?.()
    passthroughRef.current = null
  }, [])

  useEffect(() => () => passthroughRef.current?.(), [])

  const onDragStart = useCallback(
    ({ active }: { active: { id: string | number } }) => {
      if (!canSplit) {
        return
      }
      const matched = visibleItems.find((item) => item.id === String(active.id))
      if (matched) {
        setActiveDragTab(matched.id)
        passthroughRef.current?.()
        passthroughRef.current = acquireWebviewsDragPassthrough()
      }
    },
    [canSplit, visibleItems]
  )

  const onDragEnd = useCallback(
    ({ active, over }: DragEndEvent) => {
      finishDrag()
      if (!over) {
        return
      }
      const dropSlot = parseRightSidebarSplitDropId(String(over.id))
      if (dropSlot) {
        const matched = visibleItems.find((item) => item.id === String(active.id))
        if (!matched) {
          return
        }
        const nextSplit = resolveRightSidebarSplitDrop({
          primaryTab: effectiveTab,
          secondaryTab: secondaryEffectiveTab,
          draggedTab: matched.id,
          targetSlot: dropSlot
        })
        if (nextSplit) {
          setRightSidebarSplitTabs(nextSplit.primaryTab, nextSplit.secondaryTab)
        }
        return
      }
      if (active.id !== over.id) {
        onStripReorder(String(active.id), String(over.id))
      }
    },
    [
      effectiveTab,
      finishDrag,
      onStripReorder,
      secondaryEffectiveTab,
      setRightSidebarSplitTabs,
      visibleItems
    ]
  )

  return { activeDragTab, onDragStart, onDragCancel: finishDrag, onDragEnd }
}

export function RightSidebarSplitToggleButton({
  canSplit,
  isSplit,
  effectiveTab,
  secondaryEffectiveTab,
  visibleItems,
  setRightSidebarSecondaryTab,
  setRightSidebarSplitTabs
}: {
  canSplit: boolean
  isSplit: boolean
  effectiveTab: ActiveRightSidebarTab
  secondaryEffectiveTab: ActiveRightSidebarTab | null
  visibleItems: ActivityBarItem[]
  setRightSidebarSecondaryTab: (tab: ActiveRightSidebarTab | null) => void
  setRightSidebarSplitTabs: (
    primaryTab: ActiveRightSidebarTab,
    secondaryTab: ActiveRightSidebarTab | null
  ) => void
}): React.JSX.Element | null {
  const t = useTranslate()
  if (!canSplit) {
    return null
  }
  const label = isSplit
    ? t('auto.components.right.sidebar.split.closeLowerSplit', 'Close lower split')
    : t('auto.components.right.sidebar.split.splitDown', 'Split panel down')

  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <button
          type="button"
          data-right-sidebar-split-toggle=""
          aria-pressed={isSplit}
          className={cn('sidebar-toggle mr-0.5', isSplit && 'text-foreground')}
          onClick={() => {
            if (secondaryEffectiveTab !== null) {
              setRightSidebarSecondaryTab(null)
              return
            }
            const nextSecondary = pickDefaultSecondaryTab(effectiveTab, visibleItems)
            if (nextSecondary) {
              setRightSidebarSplitTabs(effectiveTab, nextSecondary)
            }
          }}
          {...keepPaneFocusPressProps}
          aria-label={label}
        >
          <SplitSquareVertical size={15} />
        </button>
      </TooltipTrigger>
      <TooltipContent side="bottom" sideOffset={6}>
        {label}
      </TooltipContent>
    </Tooltip>
  )
}
