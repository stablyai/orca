import { useEffect, useState } from 'react'
import { LIBRARY_KIND_ORDER, type LibraryItem, type LibraryKind } from './library-model'

const PLUGIN_COMMAND = { pluginKey: 'quibo.quibo-factory', commandId: 'library' }

function isKind(value: unknown): value is LibraryKind {
  return LIBRARY_KIND_ORDER.some((kind) => kind === value)
}

function parseItem(value: unknown): LibraryItem | null {
  if (typeof value !== 'object' || value === null) {
    return null
  }
  const record = new Map(Object.entries(value))
  const id = record.get('id')
  const source = record.get('source')
  const kind = record.get('kind')
  const path = record.get('path')
  const title = record.get('title')
  const summary = record.get('summary')
  const body = record.get('body')
  if (
    typeof id !== 'string' ||
    typeof source !== 'string' ||
    !isKind(kind) ||
    typeof path !== 'string' ||
    typeof title !== 'string'
  ) {
    return null
  }
  return {
    id,
    source,
    kind,
    path,
    title,
    summary: typeof summary === 'string' ? summary : '',
    body: typeof body === 'string' ? body : ''
  }
}

/** Entries the Factory plugin indexes from the library folders, or sample entries in sample mode. */
export function useLibraryItems(): LibraryItem[] {
  const [items, setItems] = useState<LibraryItem[]>([])
  useEffect(() => {
    let cancelled = false
    void window.api.plugins
      .invokeCommand(PLUGIN_COMMAND)
      .then((result) => {
        const list: unknown =
          typeof result === 'object' && result ? Reflect.get(result, 'items') : []
        if (!cancelled && Array.isArray(list)) {
          setItems(list.flatMap((entry) => parseItem(entry) ?? []))
        }
      })
      .catch(() => {
        // Plugin absent or disabled: the library stays empty.
      })
    return () => {
      cancelled = true
    }
  }, [])
  return items
}
