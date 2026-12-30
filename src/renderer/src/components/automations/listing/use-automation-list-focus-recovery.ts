import { useEffect, useRef } from 'react'
import { resolveAutomationListFocusRecovery } from './automation-list-focus-recovery'

/** Remember focused rows before unmount drops focus to body; repair only actual loss from this list and leave users who tabbed away alone. */

export const AUTOMATION_ROW_ID_ATTRIBUTE = 'data-automation-row-id'

export type AutomationListFocusRecoveryOptions = {
  rowKeys: readonly string[]
  containerRef: React.RefObject<HTMLElement | null>
  /** Focused as the last resort — it is the control that produced this list. */
  fallbackRef: React.RefObject<HTMLElement | null>
}

function focusRow(container: HTMLElement, rowKey: string, preventScroll: boolean): boolean {
  const selector = `[${AUTOMATION_ROW_ID_ATTRIBUTE}="${CSS.escape(rowKey)}"]`
  const row = container.querySelector<HTMLElement>(selector)
  row?.focus({ preventScroll })
  return row !== null
}

/** The fallback is a wrapper, so focus the control inside it rather than the box. */
export function focusAutomationListFallback(fallback: HTMLElement | null): void {
  const focusable = fallback?.querySelector<HTMLElement>('button, [tabindex]:not([tabindex="-1"])')
  ;(focusable ?? fallback)?.focus()
}

export function useAutomationListFocusRecovery({
  rowKeys,
  containerRef,
  fallbackRef
}: AutomationListFocusRecoveryOptions): void {
  const focusedRowKeyRef = useRef<string | null>(null)
  const focusedElementRef = useRef<HTMLElement | null>(null)
  const previousRowKeysRef = useRef<readonly string[]>(rowKeys)

  // Watch document focus so leaving the list clears its memory even though the container receives no event.
  useEffect(() => {
    const onFocusIn = (event: FocusEvent): void => {
      const container = containerRef.current
      const target = event.target
      if (!container || !(target instanceof HTMLElement) || !container.contains(target)) {
        focusedRowKeyRef.current = null
        focusedElementRef.current = null
        return
      }
      focusedElementRef.current = target
      focusedRowKeyRef.current =
        target
          .closest(`[${AUTOMATION_ROW_ID_ATTRIBUTE}]`)
          ?.getAttribute(AUTOMATION_ROW_ID_ATTRIBUTE) ?? null
    }
    const onFocusOut = (event: FocusEvent): void => {
      const target = event.target
      if (target !== focusedElementRef.current || !(target instanceof HTMLElement)) {
        return
      }
      queueMicrotask(() => {
        // Still mounted but no longer focused means the user blurred it (e.g. clicked empty space), not a refresh.
        if (
          focusedElementRef.current === target &&
          target.isConnected &&
          document.activeElement !== target
        ) {
          focusedRowKeyRef.current = null
          focusedElementRef.current = null
        }
      })
    }
    document.addEventListener('focusin', onFocusIn)
    document.addEventListener('focusout', onFocusOut)
    return () => {
      document.removeEventListener('focusin', onFocusIn)
      document.removeEventListener('focusout', onFocusOut)
    }
  }, [containerRef])

  useEffect(() => {
    const previousRowKeys = previousRowKeysRef.current
    previousRowKeysRef.current = rowKeys
    const container = containerRef.current
    if (!container) {
      return
    }
    // Focus still somewhere in the list means nothing was lost to repair.
    if (container.contains(document.activeElement)) {
      return
    }
    const target = resolveAutomationListFocusRecovery({
      previousRowKeys,
      nextRowKeys: rowKeys,
      focusedRowKey: focusedRowKeyRef.current,
      focusedElementRemoved: focusedElementRef.current?.isConnected === false
    })
    if (!target) {
      return
    }
    // The user may have scrolled away since focusing a row that moved groups; don't jump the list to it.
    const movedGroup = target.kind === 'row' && target.rowKey === focusedRowKeyRef.current
    focusedRowKeyRef.current = null
    focusedElementRef.current = null
    if (target.kind === 'row' && focusRow(container, target.rowKey, movedGroup)) {
      return
    }
    focusAutomationListFallback(fallbackRef.current)
  }, [rowKeys, containerRef, fallbackRef])
}
