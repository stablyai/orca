import React, { useCallback, useMemo, useRef, useState } from 'react'
import { useWheelScrollable } from './use-wheel-scrollable'

/** Track selection by row key and query so late host lists cannot retarget a keypress; clear queries on close to restore the committed display. */
export function useTypeAheadCombobox(
  deriveRowKeys: (query: string) => readonly string[],
  options?: {
    openState?: [boolean, React.Dispatch<React.SetStateAction<boolean>>]
    nonDefaultKeys?: ReadonlySet<string>
    /** Armed first while nothing is typed, so Enter keeps the current choice. */
    currentKey?: string | null
  }
): {
  query: string
  setQuery: (value: string) => void
  open: boolean
  setOpen: (open: boolean) => void
  /** Clears the query and closes — the "back out without committing" path. */
  close: () => void
  /** Radix `onOpenChange`: closing always drops an uncommitted query. */
  handleOpenChange: (next: boolean) => void
  rowKeys: readonly string[]
  armedKey: string | null
  arm: (key: string) => void
  /** Moves the arm by `step` rows, clamped to the ends. */
  moveArm: (step: number) => void
  inputRef: React.RefObject<HTMLInputElement | null>
  listId: string
  /** Ref callback for the scroll pane; also restores wheel scrolling. */
  setListNode: (node: HTMLDivElement | null) => void
} {
  const [query, setQuery] = useState('')
  const localOpen = useState(false)
  const [open, setOpen] = options?.openState ?? localOpen
  const [armed, setArmed] = useState<{ key: string; query: string } | null>(null)
  const rowKeys = deriveRowKeys(query)
  const nonDefaultKeys = options?.nonDefaultKeys
  const inputRef = useRef<HTMLInputElement>(null)
  // Radix Dialog’s react-remove-scroll cancels portaled wheel events; scroll this pane explicitly.
  const { ref: listRef, setNode: setListNode } = useWheelScrollable<HTMLDivElement>()
  const listId = React.useId()

  // A stale arm (aimed at an earlier query) falls back to the first default-armable row.
  const armedKey = armed !== null && armed.query === query ? armed.key : null
  const explicitIndex = armedKey === null ? -1 : rowKeys.indexOf(armedKey)
  const currentIndex =
    query === '' && options?.currentKey ? rowKeys.indexOf(options.currentKey) : -1
  const firstIndex = nonDefaultKeys
    ? rowKeys.findIndex((key) => !nonDefaultKeys.has(key))
    : rowKeys.length > 0
      ? 0
      : -1
  const defaultIndex = currentIndex >= 0 ? currentIndex : firstIndex
  const armedIndex = explicitIndex >= 0 ? explicitIndex : defaultIndex
  const resolvedKey = armedIndex >= 0 ? (rowKeys[armedIndex] ?? null) : null

  React.useEffect(() => {
    if (open) {
      listRef.current?.querySelector('[data-armed="true"]')?.scrollIntoView({ block: 'nearest' })
    }
  }, [listRef, open, armedIndex, rowKeys.length])

  const arm = useCallback((key: string) => setArmed({ key, query }), [query])

  const moveArm = useCallback(
    (step: number): void => {
      if (rowKeys.length === 0) {
        return
      }
      const nextIndex =
        armedIndex < 0
          ? step > 0
            ? 0
            : rowKeys.length - 1
          : Math.min(Math.max(armedIndex + step, 0), rowKeys.length - 1)
      const next = rowKeys[nextIndex]
      if (next !== undefined) {
        setArmed({ key: next, query })
      }
    },
    [armedIndex, query, rowKeys]
  )

  const close = useCallback((): void => {
    setOpen(false)
    setQuery('')
    setArmed(null)
  }, [setOpen])

  const handleOpenChange = useCallback(
    (next: boolean): void => {
      if (next) {
        setOpen(true)
        return
      }
      close()
    },
    [close, setOpen]
  )

  return useMemo(
    () => ({
      query,
      setQuery,
      open,
      setOpen,
      close,
      handleOpenChange,
      rowKeys,
      armedKey: resolvedKey,
      arm,
      moveArm,
      inputRef,
      listId,
      setListNode
    }),
    [
      arm,
      close,
      handleOpenChange,
      listId,
      moveArm,
      open,
      query,
      resolvedKey,
      rowKeys,
      setListNode,
      setOpen
    ]
  )
}

export function isWithinComboboxRoot(target: EventTarget | null, rootAttribute: string): boolean {
  return target instanceof Element && target.closest(`[${rootAttribute}="true"]`) !== null
}
