import React, { createContext, useContext, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { cn } from '@/lib/class-names'
import {
  beginRowDialogOperation,
  returnFocusAfterRowDialog,
  returnFocusFromRemovedGroup,
  type RowDialogOperation
} from './usage-row-focus-return'

/**
 * A roster row's content and its action items, kept as one value so every route that renders the
 * row also renders its actions. `content` already reserves line-1 room for exactly `actions`.
 */
export type UsageRowParts = {
  providerKey: string
  content: React.ReactNode
  actions: readonly React.ReactNode[]
  withExtraActions: (extra: readonly React.ReactNode[]) => UsageRowParts
}

/**
 * Row parts whose content is rendered for its action count, so appending actions also rebuilds the
 * content's line-1 reservation from the same list.
 */
export function createUsageRowParts(
  providerKey: string,
  renderContent: (actionCount: number) => React.ReactNode,
  actions: readonly React.ReactNode[] = []
): UsageRowParts {
  return {
    providerKey,
    content: renderContent(actions.length),
    actions,
    withExtraActions: (extra) =>
      createUsageRowParts(providerKey, renderContent, [...actions, ...extra])
  }
}

/** Row parts for a fixed label with no reservation, such as a fixture's standalone submenu row. */
export function staticUsageRowParts(
  providerKey: string,
  content: React.ReactNode,
  actions: readonly React.ReactNode[] = []
): UsageRowParts {
  return createUsageRowParts(providerKey, () => content, actions)
}

type UsageRowFocusContextValue = {
  groupRef: React.RefObject<HTMLDivElement | null>
}

const UsageRowFocusContext = createContext<UsageRowFocusContextValue | null>(null)

/**
 * The row and its actions are sibling menu items; this wrapper only groups them visually and owns
 * focus return for the group. The action strip sits on the first line, left of the chevron.
 */
export function UsageRowGroup({
  providerKey,
  actions,
  hasChevron,
  children
}: {
  providerKey: string
  actions: readonly React.ReactNode[]
  /** Submenu rows end in a chevron the strip must stay clear of. */
  hasChevron: boolean
  children: React.ReactNode
}): React.JSX.Element {
  const groupRef = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    const group = groupRef.current
    return () => {
      if (group) {
        returnFocusFromRemovedGroup(group)
      }
    }
  }, [])
  const context = useMemo(() => ({ groupRef }), [])
  return (
    <UsageRowFocusContext value={context}>
      <div
        ref={groupRef}
        data-usage-row-group={providerKey}
        // Why the wrapper fills: a highlighted action should still read as part of its row.
        className="relative has-[[data-usage-row-action][data-highlighted]]:bg-black/8 dark:has-[[data-usage-row-action][data-highlighted]]:bg-white/14"
      >
        {children}
        {actions.length > 0 ? (
          <div
            className={cn(
              // Why pointer-events: gaps between chips stay part of the row's own hover target.
              'pointer-events-none absolute top-2.5 flex items-center gap-1 *:pointer-events-auto',
              // Row padding (14px), plus the 14px chevron and its 12px gap on submenu rows.
              hasChevron ? 'right-10' : 'right-3.5'
            )}
          >
            {actions}
          </div>
        ) : null}
      </div>
    </UsageRowFocusContext>
  )
}

/**
 * For a dialog opened from a roster row: returns focus to the row's reset action (or row, or the
 * open roster) once the dialog's focus trap releases. Null outside the roster.
 */
export function useUsageRowDialogFocusReturn(open: boolean): {
  contentRef: (node: HTMLElement | null) => void
  onOpenAutoFocus: (event: Event) => void
  onCloseAutoFocus: (event: Event) => void
} | null {
  const context = useContext(UsageRowFocusContext)
  const operationRef = useRef<RowDialogOperation | null>(null)
  // A delayed FocusScope callback must keep its own operation across callback replacement.
  const [operation, setOperation] = useState<RowDialogOperation | null>(null)
  const contentRef = useRef<HTMLElement | null>(null)
  useLayoutEffect(() => {
    if (!context || !open) {
      return
    }
    // Why a new operation per opening: a reopen must not inherit the previous dialog's authority.
    const previous = operationRef.current
    if (previous) {
      previous.settled = true
      previous.dispose()
    }
    // Why pass the content: a reopen during the exit animation keeps the same mounted dialog, so
    // its open auto-focus does not fire again to bind it.
    const next = beginRowDialogOperation(context.groupRef.current, contentRef.current)
    operationRef.current = next
    setOperation(next)
  }, [context, open])
  if (!context) {
    return null
  }
  return {
    contentRef: (node) => {
      contentRef.current = node
    },
    onOpenAutoFocus: (event) => {
      if (
        operation &&
        operationRef.current === operation &&
        operation.content === null &&
        event.target instanceof HTMLElement
      ) {
        operation.content = event.target
      }
    },
    onCloseAutoFocus: (event) => {
      if (operation && operationRef.current === operation) {
        returnFocusAfterRowDialog(operation, event.target)
      }
    }
  }
}
