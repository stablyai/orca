import { subscribeBackendReady } from '@/runtime/hosts/wsl/wsl-distro-running-signal'
import { useEffect, useMemo } from 'react'
import { create } from 'zustand'
import type { PluginHostListEntry } from '#shared/plugins/plugin-list-entry'
import type { PluginStatusBarItemAlignment } from '#shared/plugins/contributions/plugin-status-bar-item-contribution'
import type { PluginStatusBarOverrides } from '#shared/plugins/contributions/plugin-status-bar-state'
import type { PluginDeclarativeTone } from '#shared/plugins/declarative/plugin-declarative-catalog'
import {
  fromPlugin,
  installedPluginDisplayNames,
  isLivePlugin,
  usePluginPanelsStore,
  ensurePluginPanelsLoaded,
  type ActivePluginCommand
} from '../catalog/plugin-contribution-catalog'
import { collectPluginFontFamilies } from '@/store/plugins/appearance/plugin-fonts'
import type { Translate } from '../../../i18n/use-translate'

/** A status bar item of an enabled plugin, with its worker's changes applied. */
export type ActivePluginStatusBarItem = {
  key: string
  pluginName: string
  text?: string
  privateUseFontFamily?: string
  icon?: string
  alignment: PluginStatusBarItemAlignment
  tone: PluginDeclarativeTone
  tooltip: string
  command: ActivePluginCommand | null
}

/** Mirrors main's snapshot of `statusBar.update` changes. */
const usePluginStatusBarStore = create<{ overrides: PluginStatusBarOverrides }>(() => ({
  overrides: {}
}))

let watching = false
let revision = 0

function watchPluginStatusBar(): void {
  const plugins = window.api?.plugins
  if (watching || !plugins?.statusBarState || !plugins.onStatusBarChanged) {
    return
  }
  const { statusBarState, onStatusBarChanged } = plugins
  watching = true
  const refresh = (): void => {
    const request = ++revision
    void statusBarState()
      .catch(() => ({}))
      .then((overrides) => {
        if (request === revision) {
          usePluginStatusBarStore.setState({ overrides })
        }
      })
  }
  onStatusBarChanged((overrides) => {
    revision += 1
    usePluginStatusBarStore.setState({ overrides })
  })
  subscribeBackendReady(refresh)
  refresh()
}

function collectPluginStatusBarItems(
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
      const privateUseFontFamily =
        plugin.fonts?.length && item.text && /\p{Co}/u.test(item.text)
          ? collectPluginFontFamilies([plugin])
              .map((family) => JSON.stringify(family))
              .join(', ')
          : undefined
      const command = plugin.commands.find((candidate) => candidate.id === declared.command)
      const pluginNames = (names ??= installedPluginDisplayNames(plugins, t))
      const pluginName = pluginNames.get(plugin.pluginKey) ?? plugin.name
      return [
        {
          key: `${plugin.pluginKey}/${declared.id}`,
          pluginName,
          ...(item.text ? { text: item.text } : {}),
          ...(privateUseFontFamily ? { privateUseFontFamily } : {}),
          ...(item.icon ? { icon: item.icon } : {}),
          alignment: declared.alignment ?? 'right',
          tone: item.tone ?? 'neutral',
          tooltip: item.tooltip || pluginName,
          command: command ? fromPlugin(plugin, command, pluginNames) : null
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
