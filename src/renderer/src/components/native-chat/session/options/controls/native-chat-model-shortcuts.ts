import { useCallback, useMemo, useSyncExternalStore } from 'react'

export type ModelShortcut = { modelId: string; label: string }
export const MODEL_SHORTCUT_LIMIT = 2
export const MODEL_SHORTCUT_LABEL_LIMIT = 32

const prefix = 'orca:native-chat:model-shortcuts:v1:'
const changeEvent = 'orca:native-chat:model-shortcuts-changed'
const empty: readonly ModelShortcut[] = []

function read(key: string): string | null {
  try {
    return localStorage.getItem(key)
  } catch {
    return null
  }
}

function parse(raw: string | null): readonly ModelShortcut[] {
  try {
    const value: unknown = JSON.parse(raw ?? 'null')
    if (!Array.isArray(value)) {
      return empty
    }
    const shortcuts: ModelShortcut[] = []
    for (const entry of value) {
      if (
        typeof entry?.modelId === 'string' &&
        entry.modelId &&
        typeof entry.label === 'string' &&
        entry.label.trim() &&
        entry.label.length <= MODEL_SHORTCUT_LABEL_LIMIT &&
        !shortcuts.some((shortcut) => shortcut.modelId === entry.modelId)
      ) {
        shortcuts.push({ modelId: entry.modelId, label: entry.label })
        if (shortcuts.length === MODEL_SHORTCUT_LIMIT) {
          break
        }
      }
    }
    return shortcuts
  } catch {
    return empty
  }
}

export function useNativeChatModelShortcuts(agent: string | undefined) {
  const key = agent ? prefix + agent : null
  const getSnapshot = useCallback(() => (key ? read(key) : null), [key])
  const subscribe = useCallback(
    (notify: () => void) => {
      if (!key) {
        return () => {}
      }
      const onStorage = (event: StorageEvent): void => {
        if (event.key === key || event.key === null) {
          notify()
        }
      }
      const onChange = (event: Event): void => {
        if (event instanceof CustomEvent && event.detail === key) {
          notify()
        }
      }
      window.addEventListener('storage', onStorage)
      window.addEventListener(changeEvent, onChange)
      return () => {
        window.removeEventListener('storage', onStorage)
        window.removeEventListener(changeEvent, onChange)
      }
    },
    [key]
  )
  const raw = useSyncExternalStore(subscribe, getSnapshot)
  const shortcuts = useMemo(() => parse(raw), [raw])
  const update = (modelId: string, label: string | null): boolean => {
    if (!key) {
      return false
    }
    const current = parse(read(key))
    const exists = current.some((shortcut) => shortcut.modelId === modelId)
    if (label !== null && !exists && current.length >= MODEL_SHORTCUT_LIMIT) {
      return false
    }
    const next =
      label === null
        ? current.filter((shortcut) => shortcut.modelId !== modelId)
        : exists
          ? current.map((shortcut) =>
              shortcut.modelId === modelId ? { modelId, label } : shortcut
            )
          : [...current, { modelId, label }]
    try {
      localStorage.setItem(key, JSON.stringify(next))
    } catch {
      return false
    }
    window.dispatchEvent(new CustomEvent(changeEvent, { detail: key }))
    return true
  }
  return { shortcuts, update }
}
