import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { GitStatusEntry } from '../../../../../../shared/git/status/git-status-types'
import {
  getSelectionRangeKeys,
  reconcileSourceControlSelectionState,
  type FlatEntry
} from '../listing/use-selection'
import type { NestedRepository } from './nested-repository-scan'

export type NestedSelectionRow = FlatEntry & { repository: NestedRepository }

export function nestedSelectionKey(repository: NestedRepository, entry: GitStatusEntry): string {
  return `${repository.path}\0${entry.area}:${entry.path}`
}

function isMacPlatform(): boolean {
  return typeof navigator !== 'undefined' && navigator.userAgent.includes('Mac')
}

/** Row selection over every nested repository, mirroring the main list's click, Shift, and Cmd/Ctrl rules. */
export function useNestedRepositorySelection({
  rows,
  onOpen
}: {
  rows: NestedSelectionRow[]
  onOpen: (repository: NestedRepository, entry: GitStatusEntry) => void
}) {
  const [selectedKeys, setSelectedKeys] = useState<Set<string>>(new Set())
  const [anchorKey, setAnchorKey] = useState<string | null>(null)
  const rowsRef = useRef(rows)
  const anchorKeyRef = useRef<string | null>(anchorKey)
  const selectedKeysRef = useRef(selectedKeys)
  const onOpenRef = useRef(onOpen)

  useEffect(() => {
    rowsRef.current = rows
  }, [rows])

  useEffect(() => {
    anchorKeyRef.current = anchorKey
  }, [anchorKey])

  useEffect(() => {
    selectedKeysRef.current = selectedKeys
  }, [selectedKeys])

  useEffect(() => {
    onOpenRef.current = onOpen
  }, [onOpen])

  // Prune rows that disappeared (staged away, discarded) before bulk actions read stale keys.
  const reconciledSelection = useMemo(
    () => reconcileSourceControlSelectionState({ selectedKeys, anchorKey, flatEntries: rows }),
    [selectedKeys, anchorKey, rows]
  )
  if (reconciledSelection.selectedKeys !== selectedKeys) {
    setSelectedKeys(new Set(reconciledSelection.selectedKeys))
  }
  if (reconciledSelection.anchorKey !== anchorKey) {
    setAnchorKey(reconciledSelection.anchorKey)
  }

  const handleSelect = useCallback(
    (event: React.MouseEvent, repository: NestedRepository, entry: GitStatusEntry) => {
      const key = nestedSelectionKey(repository, entry)
      const isShift = event.shiftKey
      const isCmdOrCtrl = isMacPlatform() ? event.metaKey : event.ctrlKey

      if (isShift) {
        const nextSelected = getSelectionRangeKeys(rowsRef.current, anchorKeyRef.current, key)
        if (nextSelected) {
          setSelectedKeys(nextSelected)
          return
        }
        // A vanished anchor falls back to a plain click instead of selecting from an invisible row.
        setSelectedKeys(new Set())
        setAnchorKey(key)
        onOpenRef.current(repository, entry)
      } else if (isCmdOrCtrl) {
        if (selectedKeysRef.current.has(key)) {
          setSelectedKeys((previous) => {
            const next = new Set(previous)
            next.delete(key)
            return next
          })
        } else {
          setSelectedKeys((previous) => new Set(previous).add(key))
          setAnchorKey(key)
        }
      } else {
        setSelectedKeys((previous) => (previous.size > 0 ? new Set() : previous))
        setAnchorKey(key)
        onOpenRef.current(repository, entry)
      }
    },
    []
  )

  const handleContextMenu = useCallback((repository: NestedRepository, entry: GitStatusEntry) => {
    const key = nestedSelectionKey(repository, entry)
    if (!selectedKeysRef.current.has(key)) {
      setSelectedKeys(new Set([key]))
      setAnchorKey(key)
    }
  }, [])

  const clearSelection = useCallback(() => {
    setSelectedKeys(new Set())
    setAnchorKey(null)
  }, [])

  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent): void => {
      if (event.key === 'Escape' && selectedKeys.size > 0) {
        event.preventDefault()
        clearSelection()
      }
    }
    document.addEventListener('keydown', handleKeyDown)
    return () => document.removeEventListener('keydown', handleKeyDown)
  }, [selectedKeys.size, clearSelection])

  return { selectedKeys, handleSelect, handleContextMenu, clearSelection }
}
