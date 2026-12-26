import type { Tab } from '../../../../../shared/workspace-layout/tab-groups/tab-types'

type PositionedTab = {
  position: number
  tab: Tab
}

export type WebSessionExistingTabIndex = {
  getEditorUnifiedTab: (fileId: string, hostTabId: string) => Tab | null
  getEditorUnifiedTabByHostId: (hostTabId: string) => Tab | null
}

type BuildWebSessionExistingTabIndexArgs = {
  unifiedTabs: readonly Tab[]
}

function setFirst<K, V>(map: Map<K, V>, key: K, value: V): void {
  if (!map.has(key)) {
    map.set(key, value)
  }
}

export function buildWebSessionExistingTabIndex({
  unifiedTabs
}: BuildWebSessionExistingTabIndexArgs): WebSessionExistingTabIndex {
  let indexes: {
    editorTabById: Map<string, PositionedTab>
    editorTabByFileId: Map<string, PositionedTab>
  } | null = null
  // Terminal-only snapshots avoid walking unified tabs unless mirrored editors are present.
  const getIndexes = (): NonNullable<typeof indexes> => {
    if (!indexes) {
      const editorTabById = new Map<string, PositionedTab>()
      const editorTabByFileId = new Map<string, PositionedTab>()
      unifiedTabs.forEach((tab, position) => {
        if (tab.contentType === 'editor' || tab.contentType === 'diff') {
          const positioned = { position, tab }
          setFirst(editorTabById, tab.id, positioned)
          setFirst(editorTabByFileId, tab.entityId, positioned)
        }
      })
      indexes = { editorTabById, editorTabByFileId }
    }
    return indexes
  }

  return {
    getEditorUnifiedTabByHostId: (hostTabId) =>
      getIndexes().editorTabById.get(hostTabId)?.tab ?? null,
    getEditorUnifiedTab: (fileId, hostTabId) => {
      const { editorTabById, editorTabByFileId } = getIndexes()
      const byHostId = editorTabById.get(hostTabId)
      const byFileId = editorTabByFileId.get(fileId)
      // Match former Array.find behavior: duplicate legacy entries resolve to the first candidate under either key.
      if (byHostId && byFileId) {
        return byHostId.position <= byFileId.position ? byHostId.tab : byFileId.tab
      }
      return byHostId?.tab ?? byFileId?.tab ?? null
    }
  }
}
