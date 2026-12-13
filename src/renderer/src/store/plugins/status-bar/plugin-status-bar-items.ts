import { useEffect, useMemo } from 'react'
import { create } from 'zustand'
import type { PluginHostListEntry } from '../../../../../shared/plugins/plugin-list-entry'
import type { PluginStatusBarItemAlignment } from '../../../../../shared/plugins/contributions/plugin-status-bar-item-contribution'
import type { PluginStatusBarOverrides } from '../../../../../shared/plugins/contributions/plugin-status-bar-state'
import type { PluginStatusBarMenuEntry } from '../../../../../shared/plugins/contributions/plugin-status-bar-menu'
import type { PluginDeclarativeTone } from '../../../../../shared/plugins/declarative/plugin-declarative-catalog'
import {
  fromPlugin,
  installedPluginDisplayNames,
  isLivePlugin,
  usePluginPanelsStore,
  ensurePluginPanelsLoaded,
  type ActivePluginCommand
} from '../catalog/plugin-contribution-catalog'
import type { Translate } from '../../../i18n/use-translate'

export type ActivePluginStatusBarMenuEntry =
  | { kind: 'separator'; key: string }
  | {
      kind: 'row'
      key: string
      label: string
      detail?: string
      icon?: string
      tone: PluginDeclarativeTone
      disabled: boolean
      /** Null: a note, or a command the plugin no longer contributes. */
      command: ActivePluginCommand | null
    }

/** A status bar item of an enabled plugin, with its worker's changes applied. */
export type ActivePluginStatusBarItem = {
  key: string
  pluginName: string
  text?: string
  icon?: string
  alignment: PluginStatusBarItemAlignment
  tone: PluginDeclarativeTone
  tooltip: string
  command: ActivePluginCommand | null
  /** Rows of the menu a press opens instead of running `command`; empty: no menu. */
  menu: ActivePluginStatusBarMenuEntry[]
  menuTitle?: string
}

/** Mirrors main's snapshot of `statusBar.update` changes. */
export const usePluginStatusBarStore = create<{ overrides: PluginStatusBarOverrides }>(() => ({
  overrides: {}
}))

let watching = false

function watchPluginStatusBar(): void {
  const plugins = window.api?.plugins
  if (watching || !plugins?.statusBarState || !plugins.onStatusBarChanged) {
    return
  }
  watching = true
  plugins.onStatusBarChanged((overrides) => usePluginStatusBarStore.setState({ overrides }))
  void plugins
    .statusBarState()
    .then((overrides) => usePluginStatusBarStore.setState({ overrides }))
    // Why ignored: an older host has no runtime changes; items keep their manifest values.
    .catch(() => undefined)
}

function resolveMenu(
  plugin: PluginHostListEntry,
  entries: readonly PluginStatusBarMenuEntry[] | undefined,
  pluginNames: ReadonlyMap<string, string>
): ActivePluginStatusBarMenuEntry[] {
  return (entries ?? []).map((entry, index) => {
    if (!('id' in entry)) {
      return { kind: 'separator', key: `separator-${index}` }
    }
    const command = plugin.commands.find((candidate) => candidate.id === entry.command)
    return {
      kind: 'row',
      key: entry.id,
      label: entry.label,
      ...(entry.detail ? { detail: entry.detail } : {}),
      ...(entry.icon ? { icon: entry.icon } : {}),
      tone: entry.tone ?? 'neutral',
      disabled: entry.disabled === true,
      command: command ? fromPlugin(plugin, command, pluginNames) : null
    }
  })
}

export function collectPluginStatusBarItems(
  plugins: readonly PluginHostListEntry[],
  overrides: PluginStatusBarOverrides,
  t?: Translate
): ActivePluginStatusBarItem[] {
  let names: ReadonlyMap<string, string> | undefined
  return plugins.filter(isLivePlugin).flatMap((plugin) =>
    (plugin.statusBarItems ?? []).flatMap((declared) => {
      const item = { ...declared, ...overrides[plugin.pluginKey]?.[declared.id] }
      if (item.visible === false || (!item.text && !item.icon)) {
        return []
      }
      const command = plugin.commands.find((candidate) => candidate.id === declared.command)
      const pluginNames = (names ??= installedPluginDisplayNames(plugins, t))
      const pluginName = pluginNames.get(plugin.pluginKey) ?? plugin.name
      return [
        {
          key: `${plugin.pluginKey}/${declared.id}`,
          pluginName,
          ...(item.text ? { text: item.text } : {}),
          ...(item.icon ? { icon: item.icon } : {}),
          alignment: declared.alignment ?? 'right',
          tone: item.tone ?? 'neutral',
          tooltip: item.tooltip || pluginName,
          command: command ? fromPlugin(plugin, command, pluginNames) : null,
          menu: resolveMenu(plugin, item.menu, pluginNames),
          ...(item.menuTitle ? { menuTitle: item.menuTitle } : {})
        }
      ]
    })
  )
}

export function usePluginStatusBarItems(): ActivePluginStatusBarItem[] {
  const plugins = usePluginPanelsStore((state) => state.plugins)
  const overrides = usePluginStatusBarStore((state) => state.overrides)
  useEffect(() => {
    ensurePluginPanelsLoaded()
    watchPluginStatusBar()
  }, [])
  return useMemo(() => collectPluginStatusBarItems(plugins, overrides), [plugins, overrides])
}
