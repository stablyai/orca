import type { NativeSettingsProjection } from '../core-desktop/native-settings-projection'

// Keys of removed projects are never pruned, so the list is bounded to keep the UI file small.
const MAX_COLLAPSED_PROJECT_KEYS = 200

type CollapsedProjectStore = Pick<NativeSettingsProjection, 'getUI' | 'requestCoreWrite'>

let store: CollapsedProjectStore | null = null

export function configureCollapsedTrayProjects(next: CollapsedProjectStore | null): void {
  store = next
}

function readKeys(): string[] {
  const keys = store?.getUI().trayAgentPanelCollapsedProjectKeys
  return Array.isArray(keys) ? keys.filter((key) => typeof key === 'string') : []
}

/** Folded projects survive restarts, like the sidebar's folded sections. */
export function readCollapsedTrayProjectKeys(): ReadonlySet<string> {
  return new Set(readKeys())
}

export function setTrayProjectCollapsed(key: string, collapsed: boolean): void {
  if (!store) {
    return
  }
  const others = readKeys().filter((existing) => existing !== key)
  const next = collapsed ? [...others, key].slice(-MAX_COLLAPSED_PROJECT_KEYS) : others
  void store.requestCoreWrite({ kind: 'ui', updates: { trayAgentPanelCollapsedProjectKeys: next } })
}
