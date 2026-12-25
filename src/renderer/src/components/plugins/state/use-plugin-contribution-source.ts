import { useEffect, useMemo, useState } from 'react'
import type { PluginHostListEntry } from '../../../../../shared/plugins/plugin-list-entry'
import type { PluginManifest } from '../../../../../shared/plugins/manifest/plugin-manifest'
import { usePluginIconThemes } from '@/store/plugins/appearance/plugin-icon-themes'
import { usePluginMotionPresets } from '@/store/plugins/appearance/plugin-motion-presets'
import {
  ensurePluginLanguagePacksLoaded,
  usePluginLanguagePackStore
} from '@/store/plugins/localization/plugin-language-packs'
import {
  pluginSyntaxRevisionKey,
  usePluginSyntaxFailureStore
} from '@/store/plugins/syntax/plugin-syntax-failures'
import { usePluginSyntaxes } from '@/store/plugins/syntax/plugin-syntax-packs'
import { usePluginTerminalThemes, usePluginThemes } from '@/store/plugins/appearance/plugin-themes'
import {
  EMPTY_CONTRIBUTION_SOURCE,
  manifestContributionSource,
  type PluginContributionSource
} from '../presentation/plugin-contributions'
import { statusBarItemTitles } from '../presentation/plugin-contribution-row-labels'

/** What an installed plugin adds right now, from Orca's live registrations; empty for others. */
function useInstalledPluginContributionSource(
  plugin: PluginHostListEntry | null
): PluginContributionSource {
  const appThemes = usePluginThemes()
  const terminalThemes = usePluginTerminalThemes()
  const iconThemes = usePluginIconThemes()
  const motionPresets = usePluginMotionPresets()
  const syntaxes = usePluginSyntaxes()
  // Why the raw store: usable-only filtering would hide the incomplete packs this page explains.
  const languagePacks = usePluginLanguagePackStore((state) => state.entries)
  const failures = usePluginSyntaxFailureStore((state) => state.failures)
  useEffect(() => ensurePluginLanguagePacksLoaded(), [])

  return useMemo(() => {
    if (!plugin) {
      return EMPTY_CONTRIBUTION_SOURCE
    }
    const ours = <Entry extends { pluginKey: string }>(entries: readonly Entry[]): Entry[] =>
      entries.filter((entry) => entry.pluginKey === plugin.pluginKey)
    return {
      themes: ours(appThemes),
      terminalThemes: ours(terminalThemes),
      iconThemes: ours(iconThemes),
      motionPresets: ours(motionPresets).map((preset) => ({
        id: preset.id,
        label: preset.label
      })),
      fonts: plugin.fonts?.map((font) => font.family) ?? [],
      syntaxes: ours(syntaxes).map((syntax) => ({
        ...syntax,
        failed: Boolean(failures[pluginSyntaxRevisionKey(syntax)])
      })),
      languagePacks: ours(languagePacks),
      panels: plugin.panels.map((panel) => panel.title),
      customEditors: plugin.customEditors ?? [],
      vmRecipes: plugin.vmRecipes?.map((recipe) => recipe.name) ?? [],
      newFiles: plugin.newFiles ?? [],
      statusBarItems: statusBarItemTitles(plugin.statusBarItems),
      mcpServers: plugin.mcpServers ?? []
    }
  }, [
    plugin,
    appThemes,
    terminalThemes,
    iconThemes,
    motionPresets,
    syntaxes,
    languagePacks,
    failures
  ])
}

/** An installed plugin's declared manifest, read when its page opens; undefined until read, null if
 *  unreadable. Keyed by revision too, so a same-key update never pairs old contents with new trust. */
export function useInstalledPluginManifest(
  plugin: Pick<PluginHostListEntry, 'pluginKey' | 'consentFingerprint' | 'source'> | null
): PluginManifest | null | undefined {
  const [loaded, setLoaded] = useState<{
    key: string
    manifest: PluginManifest | null
  } | null>(null)
  const pluginKey = plugin?.pluginKey ?? null
  const revision = plugin?.consentFingerprint ?? plugin?.source?.contentHash ?? ''
  const key = pluginKey ? `${pluginKey}@${revision}` : null
  useEffect(() => {
    if (!pluginKey || !key) {
      return
    }
    let stale = false
    window.api.plugins
      .getInstalledManifest({ pluginKey })
      .then((manifest) => {
        if (!stale) {
          setLoaded({ key, manifest })
        }
      })
      .catch((cause: unknown) => {
        console.warn('[plugins] installed manifest read failed:', cause)
        if (!stale) {
          setLoaded({ key, manifest: null })
        }
      })
    return () => {
      stale = true
    }
  }, [pluginKey, key])
  return loaded && loaded.key === key ? loaded.manifest : undefined
}

function hasLiveContent(source: PluginContributionSource): boolean {
  return (
    source.themes.length +
      source.terminalThemes.length +
      source.iconThemes.length +
      (source.motionPresets?.length ?? 0) +
      source.syntaxes.length +
      source.languagePacks.length >
    0
  )
}

/**
 * Live registrations while the plugin is on (they carry coverage and grammar failures); otherwise
 * what its manifest declares, so a plugin under review or turned off still names what it adds.
 */
export function useInstalledPluginContributions(
  plugin: PluginHostListEntry | null
): PluginContributionSource {
  const live = useInstalledPluginContributionSource(plugin)
  const manifest = useInstalledPluginManifest(plugin)
  return useMemo(
    () => (hasLiveContent(live) || !manifest ? live : manifestContributionSource(manifest)),
    [live, manifest]
  )
}
