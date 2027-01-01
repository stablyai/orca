import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import type React from 'react'
import {
  areSelectionsEqual,
  getSelectionIntent,
  pruneSelection,
  updateSelection
} from '@/lib/list-interaction/list-multi-selection'
import { useReusedArrayIdentity } from '@/lib/list-interaction/use-reused-array-identity'

export type ListMultiSelection<T> = {
  visibleKeys: string[]
  selectedKeys: Set<string>
  selectedItems: T[]
  getItemForKey: (key: string) => T | undefined
  toggleSelection: (item: T) => void
  setAllSelected: (selected: boolean) => void
  /** Empties the selection; a given item becomes the anchor for a following Shift-click. */
  clearSelection: (anchor?: T) => void
  /** Returns true for selection-only gestures (Cmd/Ctrl/Shift), which must not navigate. */
  updateSelectionForGesture: (
    event: Pick<React.MouseEvent, 'metaKey' | 'ctrlKey' | 'shiftKey'>,
    item: T
  ) => boolean
  /** Right-click inside a 2+ selection acts on all of it; elsewhere it resets to the item. */
  selectForContextMenu: (item: T) => readonly T[]
}

const EMPTY_SELECTED_ITEMS: never[] = []

// Keep getKey/getScope identities stable while selecting by render order.
export function useListMultiSelection<T>({
  items,
  getKey,
  getScope,
  keepsSelection,
  getRetainedItem,
  canSelectKey,
  additiveRange = false
}: {
  items: readonly T[]
  getKey: (item: T) => string
  /** Pointerdowns outside this element clear the selection. */
  getScope: () => Element | null
  /** Pointerdowns outside the scope that leave the selection as it is. */
  keepsSelection?: (target: Element) => boolean
  /** Keeps already selected items when folded away. Ranges still use visible order. */
  getRetainedItem?: (key: string) => T | undefined
  /** Prunes temporarily unavailable keys without rebuilding the ordered list. */
  canSelectKey?: (key: string) => boolean
  additiveRange?: boolean
}): ListMultiSelection<T> {
  // Reuse equal ordered-ID arrays so gesture callbacks stay stable and row memoization survives epoch bumps.
  const { itemByKey, orderedKeys } = useMemo(() => {
    const map = new Map<string, T>()
    const keys: string[] = []
    for (let i = 0; i < items.length; i += 1) {
      const item = items[i]
      const key = getKey(item)
      if (!map.has(key)) {
        map.set(key, item)
        keys.push(key)
      }
    }
    return { itemByKey: map, orderedKeys: keys }
  }, [items, getKey])
  const visibleKeys = useReusedArrayIdentity(orderedKeys)
  const [selectedKeys, setSelectedKeys] = useState<Set<string>>(() => new Set())
  const [selectionAnchorKey, setSelectionAnchorKey] = useState<string | null>(null)

  // Why: filters/grouping can hide selected rows; prune during render so nothing sees stale ids for unrendered items.
  if (selectedKeys.size > 0 || selectionAnchorKey !== null) {
    const prunedSelection = pruneSelection(
      selectedKeys,
      selectionAnchorKey,
      itemByKey,
      getRetainedItem ? (key) => getRetainedItem(key) !== undefined : undefined,
      canSelectKey
    )
    if (!areSelectionsEqual(selectedKeys, prunedSelection.selectedIds)) {
      setSelectedKeys(prunedSelection.selectedIds)
    }
    if (selectionAnchorKey !== prunedSelection.anchorId) {
      setSelectionAnchorKey(prunedSelection.anchorId)
    }
  }

  // Reuse empty/unchanged selections so context-menu/drag callbacks and row memoization remain stable.
  const selectedItems = useReusedArrayIdentity(
    useMemo(() => {
      if (selectedKeys.size === 0) {
        return EMPTY_SELECTED_ITEMS
      }
      if (selectedKeys.size === 1) {
        const onlyKey = selectedKeys.values().next().value
        const item =
          onlyKey !== undefined ? (itemByKey.get(onlyKey) ?? getRetainedItem?.(onlyKey)) : undefined
        return item !== undefined ? [item] : EMPTY_SELECTED_ITEMS
      }
      const selected: T[] = []
      // Map insertion order matches render order, so one scan preserves order without index wrappers or sorting.
      for (const [key, item] of itemByKey) {
        if (selectedKeys.has(key)) {
          selected.push(item)
        }
      }
      // Retained items folded out of view follow the visible ones.
      if (getRetainedItem && selected.length < selectedKeys.size) {
        for (const key of selectedKeys) {
          if (!itemByKey.has(key)) {
            const retained = getRetainedItem(key)
            if (retained !== undefined) {
              selected.push(retained)
            }
          }
        }
      }
      return selected
    }, [itemByKey, selectedKeys, getRetainedItem])
  )
  const getItemForKey = useCallback((key: string) => itemByKey.get(key), [itemByKey])

  useEffect(() => {
    if (selectedKeys.size === 0) {
      return
    }

    const clearSelectionOutsideScope = (event: PointerEvent): void => {
      const target = event.target
      if (target instanceof Node && getScope()?.contains(target)) {
        return
      }
      if (target instanceof Element && keepsSelection?.(target)) {
        return
      }
      setSelectedKeys(new Set())
      setSelectionAnchorKey(null)
    }

    document.addEventListener('pointerdown', clearSelectionOutsideScope, { capture: true })
    return () => {
      document.removeEventListener('pointerdown', clearSelectionOutsideScope, { capture: true })
    }
  }, [selectedKeys.size, getScope, keepsSelection])

  // Why read through a ref: every plain click replaces the selection, and selection-keyed callbacks would re-render every memoized row.
  const latestSelectionRef = useRef<{
    visibleKeys: string[]
    selectedKeys: Set<string>
    selectionAnchorKey: string | null
    selectedItems: T[]
  } | null>(null)
  useLayoutEffect(() => {
    const current = latestSelectionRef.current
    if (current) {
      current.visibleKeys = visibleKeys
      current.selectedKeys = selectedKeys
      current.selectionAnchorKey = selectionAnchorKey
      current.selectedItems = selectedItems
    } else {
      latestSelectionRef.current = {
        visibleKeys,
        selectedKeys,
        selectionAnchorKey,
        selectedItems
      }
    }
  })

  const updateSelectionForGesture = useCallback(
    (event: Pick<React.MouseEvent, 'metaKey' | 'ctrlKey' | 'shiftKey'>, item: T): boolean => {
      const latest = latestSelectionRef.current
      if (!latest) {
        return false
      }
      const intent = getSelectionIntent(event, navigator.userAgent.includes('Mac'))
      const result = updateSelection({
        visibleIds: latest.visibleKeys,
        previousSelectedIds: latest.selectedKeys,
        previousAnchorId: latest.selectionAnchorKey,
        targetId: getKey(item),
        intent,
        additiveRange
      })
      setSelectedKeys(result.selectedIds)
      setSelectionAnchorKey(result.anchorId)
      // Plain click navigates; modifier gestures are selection-only so a batch can build without switching away.
      return intent !== 'replace'
    },
    [additiveRange, getKey]
  )

  const selectForContextMenu = useCallback(
    (item: T): readonly T[] => {
      const latest = latestSelectionRef.current
      const key = getKey(item)
      if (latest && latest.selectedKeys.has(key) && latest.selectedKeys.size > 1) {
        return latest.selectedItems
      }
      setSelectedKeys(new Set([key]))
      setSelectionAnchorKey(key)
      return [item]
    },
    [getKey]
  )

  const toggleSelection = useCallback(
    (item: T): void => {
      const key = getKey(item)
      setSelectedKeys((previous) => {
        const next = new Set(previous)
        if (next.has(key)) {
          next.delete(key)
        } else {
          next.add(key)
        }
        return next
      })
      setSelectionAnchorKey(key)
    },
    [getKey]
  )

  const setAllSelected = useCallback(
    (selected: boolean): void => {
      setSelectedKeys(new Set(selected ? visibleKeys : []))
      setSelectionAnchorKey(null)
    },
    [visibleKeys]
  )

  // Stable across visibleKeys changes so memoized rows can hold it.
  const clearSelection = useCallback(
    (anchor?: T): void => {
      setSelectedKeys((previous) => (previous.size === 0 ? previous : new Set()))
      setSelectionAnchorKey(anchor === undefined ? null : getKey(anchor))
    },
    [getKey]
  )

  return {
    visibleKeys,
    selectedKeys,
    selectedItems,
    getItemForKey,
    toggleSelection,
    setAllSelected,
    clearSelection,
    updateSelectionForGesture,
    selectForContextMenu
  }
}
