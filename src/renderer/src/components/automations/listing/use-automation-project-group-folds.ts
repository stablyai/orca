import { useEffect, useState } from 'react'

const STORAGE_KEY = 'orca.automations.projectGroupFolds'

function readCollapsed(storageKey: string): Set<string> {
  try {
    const value: unknown = JSON.parse(window.localStorage.getItem(storageKey) ?? '[]')
    if (Array.isArray(value)) {
      return new Set(value.filter((item): item is string => typeof item === 'string'))
    }
  } catch {
    // A private window or corrupt value starts expanded.
  }
  return new Set()
}

export function useAutomationProjectGroupFolds(
  groups: readonly { id: string }[],
  storageKey = STORAGE_KEY
) {
  const [saved, setSaved] = useState(() => ({ storageKey, ids: readCollapsed(storageKey) }))
  const collapsedIds = saved.storageKey === storageKey ? saved.ids : readCollapsed(storageKey)
  useEffect(() => {
    if (saved.storageKey !== storageKey) {
      setSaved({ storageKey, ids: readCollapsed(storageKey) })
    }
  }, [saved.storageKey, storageKey])

  // A search or a partial host response must not erase other projects' preferences.
  function change(ids: readonly string[], collapse: boolean): void {
    const next = new Set(collapsedIds)
    for (const id of ids) {
      if (collapse) {
        next.add(id)
      } else {
        next.delete(id)
      }
    }
    setSaved({ storageKey, ids: next })
    try {
      window.localStorage.setItem(storageKey, JSON.stringify([...next]))
    } catch {
      // Keep the in-memory state if storage is unavailable.
    }
  }

  const groupIds = groups.map((group) => group.id)
  return {
    collapsedIds,
    toggle: (id: string) => change([id], !collapsedIds.has(id)),
    expandAll: () => change(groupIds, false),
    collapseAll: () => change(groupIds, true)
  }
}
