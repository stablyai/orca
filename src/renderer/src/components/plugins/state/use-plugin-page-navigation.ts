import { pluginHostVersion } from '../../../../../shared/plugins/installation/plugin-host-version'
import { useCallback, useEffect, useRef, useState } from 'react'

function isBackShortcut(event: KeyboardEvent): boolean {
  const mac = navigator.userAgent.includes('Mac')
  return (
    (event.altKey && !event.metaKey && !event.ctrlKey && event.key === 'ArrowLeft') ||
    (mac && event.metaKey && !event.altKey && event.key === '[')
  )
}

// Why: Alt+← moves the caret in a field, and a dialog over the page owns its own keys.
function belongsToFieldOrDialog(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) {
    return false
  }
  return (
    target.isContentEditable ||
    target.closest('input, textarea, select, [role="dialog"], [role="alertdialog"]') !== null
  )
}

function rowNames(group: string | undefined): HTMLButtonElement[] {
  const scope = group ? `[data-plugin-group="${group}"] ` : ''
  return Array.from(document.querySelectorAll<HTMLButtonElement>(`${scope}[data-plugin-row-name]`))
}

function isVisible(element: HTMLElement): boolean {
  return element.getClientRects().length > 0
}

function visibleRowNear(
  group: string | undefined,
  neighbors: readonly (string | undefined)[] = []
): HTMLButtonElement | undefined {
  const rows = rowNames(group)
  for (const key of neighbors) {
    const row =
      key &&
      rows.find((name) => name.closest<HTMLElement>('[data-plugin-key]')?.dataset.pluginKey === key)
    if (row && isVisible(row)) {
      return row
    }
  }
  return rows.find(isVisible)
}

export type PluginPageNavigation = {
  openKey: string | null
  previousKey: string | null
  open: (pluginKey: string, options?: { replace?: boolean }) => void
  back: () => void
  toCatalog: () => void
  /** Removes a deleted plugin from page history; stable across renders. */
  leave: (pluginKey: string) => void
}

/**
 * Which plugin's page is open, and the way back: the back link, Alt+← or ⌘[ on Mac. Going back
 * traverses detail pages, then returns focus to the first plugin's name in the list.
 */
export function usePluginPageNavigation(
  onNavigate?: (pluginKey: string | null) => void
): PluginPageNavigation {
  const [history, setHistory] = useState<string[]>([])
  const historyRef = useRef(history)
  const openKey = history.at(-1) ?? null
  const originGroup = useRef<string | undefined>(undefined)
  const neighbors = useRef<(string | undefined)[] | null>(null)
  const [returnKey, setReturnKey] = useState<string | null>(null)

  useEffect(() => {
    if (openKey || !returnKey) {
      return
    }
    // A responsive highlight may hide the first copy of a visible catalog row.
    const names = document.querySelectorAll<HTMLButtonElement>(
      `[data-plugin-key="${CSS.escape(returnKey)}"] [data-plugin-row-name]`
    )
    const visible = Array.from(names).filter(isVisible)
    const original = visible.find(
      (name) =>
        name.closest<HTMLElement>('[data-plugin-group]')?.dataset.pluginGroup ===
        originGroup.current
    )
    // Prefer a neighbor so installing a highlight never jumps to its copy far down All plugins.
    const target =
      original ??
      (neighbors.current && visibleRowNear(originGroup.current, neighbors.current)) ??
      visible.at(0) ??
      visibleRowNear('browse')
    target?.focus()
    setReturnKey(null)
  }, [openKey, returnKey])

  const open = useCallback<PluginPageNavigation['open']>(
    (pluginKey, options) => {
      if (historyRef.current.at(-1) === pluginKey) {
        return
      }
      if (historyRef.current.length === 0) {
        originGroup.current =
          document.activeElement?.closest<HTMLElement>('[data-plugin-group]')?.dataset.pluginGroup
        const row = document.activeElement?.closest('[data-plugin-key]')
        neighbors.current = row
          ? [
              row.nextElementSibling?.getAttribute('data-plugin-key') ?? undefined,
              row.previousElementSibling?.getAttribute('data-plugin-key') ?? undefined
            ]
          : null
      }
      onNavigate?.(pluginKey)
      historyRef.current = [
        ...(options?.replace ? historyRef.current.slice(0, -1) : historyRef.current),
        pluginKey
      ]
      setHistory(historyRef.current)
    },
    [onNavigate]
  )
  const back = useCallback(() => {
    const previous = historyRef.current
    historyRef.current = previous.slice(0, -1)
    onNavigate?.(historyRef.current.at(-1) ?? null)
    if (historyRef.current.length === 0) {
      setReturnKey(previous[0] ?? null)
    }
    setHistory(historyRef.current)
  }, [onNavigate])
  const toCatalog = useCallback(() => {
    onNavigate?.(null)
    setReturnKey(historyRef.current[0] ?? null)
    historyRef.current = []
    setHistory([])
  }, [onNavigate])
  useEffect(() => {
    if (!openKey) {
      return
    }
    const onKeyDown = (event: KeyboardEvent): void => {
      if (
        isBackShortcut(event) &&
        !event.defaultPrevented &&
        !belongsToFieldOrDialog(event.target)
      ) {
        event.preventDefault()
        back()
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [openKey, back])

  const leave = useCallback(
    (pluginKey: string) => {
      const previousKey = historyRef.current.at(-1)
      historyRef.current = historyRef.current.filter((key) => key !== pluginKey)
      if (previousKey !== historyRef.current.at(-1)) {
        onNavigate?.(historyRef.current.at(-1) ?? null)
      }
      setHistory(historyRef.current)
    },
    [onNavigate]
  )
  return { openKey, previousKey: history.at(-2) ?? null, open, back, toCatalog, leave }
}

// Share the running app's version across a held-update toast and its Details dialog.
let versionRequest: Promise<string> | undefined

export function readTopoVersion(): Promise<string> {
  versionRequest ??= window.api.updater
    .getVersion()
    .then(pluginHostVersion)
    .catch((error: unknown) => {
      versionRequest = undefined
      throw error
    })
  return versionRequest
}

/** The version plugins are gated against, for "Needs Topo X" checks; null until known. Why not
 *  the raw app version: main gates on pluginHostVersion, and a development build's package version
 *  lags the fields it already reads, so the two must agree. */
export function useTopoVersion(): string | null {
  const [version, setVersion] = useState<string | null>(null)
  useEffect(() => {
    let stale = false
    void readTopoVersion()
      .then((value) => {
        if (!stale) {
          setVersion(value)
        }
      })
      .catch(() => undefined)
    return () => {
      stale = true
    }
  }, [])
  return version
}
