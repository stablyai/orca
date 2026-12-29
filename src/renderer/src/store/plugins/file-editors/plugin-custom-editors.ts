import { useEffect, useMemo } from 'react'
import { create } from 'zustand'
import type {
  PluginHostCustomEditor,
  PluginHostListEntry
} from '../../../../../shared/plugins/plugin-list-entry'
import {
  matchPluginFile,
  pluginFileMatchRank
} from '../../../../../shared/plugins/contributions/plugin-file-match'
import { customEditorMayOpenByDefault } from '../../../../../shared/plugins/contributions/plugin-custom-editor-core-file-types'
import {
  installedPluginDisplayNames,
  isLivePlugin,
  keyedPluginContribution,
  loadedPluginList,
  usePluginListDerived
} from '../catalog/plugin-contribution-catalog'
import { usePluginFramesIsolated } from '../frames/plugin-frame-isolation'

/** A custom editor from an enabled plugin. `key` is unique across plugins; `iconUrl` is its own
 *  tab icon, else the plugin's. */
export type ActivePluginCustomEditor = PluginHostCustomEditor & {
  key: string
  pluginKey: string
  pluginName: string
  iconUrl?: string
  /** It would open this file by default but needs an isolated frame this window lacks, so the
   *  file opens in Source with a notice instead. */
  frameUnavailable?: boolean
}

/** The per-file view a user picked in the toggle: an editor key, or `source`. */
export type CustomEditorViewChoice = string

const SOURCE_CHOICE = 'source'

export function collectActivePluginCustomEditors(
  plugins: readonly PluginHostListEntry[]
): ActivePluginCustomEditor[] {
  return plugins
    .filter(isLivePlugin)
    .flatMap((plugin) =>
      (plugin.customEditors ?? []).map((editor) =>
        keyedPluginContribution(plugin, editor, installedPluginDisplayNames(plugins))
      )
    )
}

/** Editors that open this file, `default` priority first. A plugin never opens an Orca-core file
 *  type by default, so there its editors are only offered. Defaults go by match, as syntaxes do
 *  (an exact name, then the longest extension), then by plugin key, not list order. */
export function customEditorsForFile(
  filePath: string,
  editors: readonly ActivePluginCustomEditor[],
  isolatedFrames = true
): ActivePluginCustomEditor[] {
  const ranks = new Map<ActivePluginCustomEditor, number>()
  const matching = editors.flatMap((editor) => {
    const match = matchPluginFile(filePath, editor)
    if (match === null) {
      return []
    }
    const takesDefault =
      editor.priority === 'default' && customEditorMayOpenByDefault(filePath, match)
    const matched =
      takesDefault && editor.frame === 'isolated' && !isolatedFrames
        ? { ...editor, priority: 'option' as const, frameUnavailable: true }
        : { ...editor, priority: takesDefault ? ('default' as const) : ('option' as const) }
    ranks.set(matched, pluginFileMatchRank(match))
    return [matched]
  })
  const byMatch = (a: ActivePluginCustomEditor, b: ActivePluginCustomEditor): number =>
    (ranks.get(b) ?? 0) - (ranks.get(a) ?? 0) ||
    (a.pluginKey < b.pluginKey ? -1 : a.pluginKey > b.pluginKey ? 1 : 0)
  return [
    ...matching.filter((editor) => editor.priority === 'default').sort(byMatch),
    ...matching.filter((editor) => editor.priority !== 'default')
  ]
}

/** Whether an enabled bytes editor could write this file; rejects when the plugin list is unavailable. */
export async function bytesCustomEditorClaims(filePath: string): Promise<boolean> {
  const plugins = await loadedPluginList()
  return collectActivePluginCustomEditors(plugins).some(
    (editor) => editor.contentKind === 'bytes' && matchPluginFile(filePath, editor) !== null
  )
}

/** The editor a file shows: the user's pick while it still exists, else the first default one. */
export function resolveCustomEditorChoice(
  editors: readonly ActivePluginCustomEditor[],
  choice: CustomEditorViewChoice | undefined
): ActivePluginCustomEditor | null {
  if (choice === SOURCE_CHOICE) {
    return null
  }
  const picked = choice ? editors.find((editor) => editor.key === choice) : undefined
  return picked ?? editors.find((editor) => editor.priority === 'default') ?? null
}

/** The name a tab's editor gave it, which shows only while the tab shows that editor. */
type CustomEditorTabTitle = { editorKey: string; title: string }

type CustomEditorViewState = {
  choices: Record<string, CustomEditorViewChoice>
  /** By tab id. */
  titles: Record<string, CustomEditorTabTitle>
  setChoice: (fileId: string, choice: CustomEditorViewChoice) => void
  setTitle: (tabId: string, title: CustomEditorTabTitle | null) => void
}

/** Why session-only: a pick names a plugin that may be gone next launch; defaults then apply. */
export const useCustomEditorViewStore = create<CustomEditorViewState>()((set) => ({
  choices: {},
  titles: {},
  setChoice: (fileId, choice) =>
    set((state) => ({ choices: { ...state.choices, [fileId]: choice } })),
  setTitle: (tabId, title) =>
    set((state) => {
      const { [tabId]: current, ...others } = state.titles
      if (title === null) {
        return current ? { titles: others } : state
      }
      return { titles: { ...others, [tabId]: title } }
    })
}))

/** Custom editors of enabled plugins, sharing the plugin-list refresh. */
export function usePluginCustomEditors(): ActivePluginCustomEditor[] {
  return usePluginListDerived(collectActivePluginCustomEditors)
}

/** The enabled editors for one file and the user's pick among them. */
export function useFileCustomEditors(
  fileId: string | null,
  filePath: string | undefined
): {
  customEditors: ActivePluginCustomEditor[]
  customEditorChoice: CustomEditorViewChoice | undefined
} {
  const all = usePluginCustomEditors()
  const isolatedFrames = usePluginFramesIsolated()
  const customEditors = useMemo(
    () => (filePath ? customEditorsForFile(filePath, all, isolatedFrames) : []),
    [filePath, all, isolatedFrames]
  )
  const customEditorChoice = useCustomEditorViewStore((state) =>
    fileId ? state.choices[fileId] : undefined
  )
  return { customEditors, customEditorChoice }
}

/** The plugin editor an editor tab shows its file in, or null for Source and non-edit views. */
export function useTabCustomEditor(file: {
  id: string
  filePath: string
  mode: string
}): ActivePluginCustomEditor | null {
  const isEdit = file.mode === 'edit'
  const { customEditors, customEditorChoice } = useFileCustomEditors(
    isEdit ? file.id : null,
    isEdit ? file.filePath : undefined
  )
  return resolveCustomEditorChoice(customEditors, customEditorChoice)
}

/** Drops a title the tab has from any editor but `editorKey`: null when Orca shows something else in
 *  the editor's place, undefined while that is not known yet. */
export function useTabTitleOwner(tabId: string, editorKey: string | null | undefined): void {
  useEffect(() => {
    const { titles, setTitle } = useCustomEditorViewStore.getState()
    if (editorKey !== undefined && titles[tabId]?.editorKey !== editorKey) {
      setTitle(tabId, null)
    }
  }, [editorKey, tabId])
}

/** The name `editor` gave its tab; null when another editor or Source is picked. */
export function useCustomEditorTabTitle(
  tabId: string,
  editor: ActivePluginCustomEditor | null
): string | null {
  return useCustomEditorViewStore((state) => {
    const named = state.titles[tabId]
    return named && named.editorKey === editor?.key ? named.title : null
  })
}
