import { createHash } from 'node:crypto'
import type { PluginThemeContribution } from '../../../shared/plugins/contributions/plugin-content-pack-contributions'
import type { PluginThemeRegistration } from '../../../shared/plugins/artifacts/plugin-theme-artifact'
import type { PluginTerminalThemeRegistration } from '../../../shared/plugins/artifacts/plugin-terminal-theme-artifact'
import { errorMessage } from '../../../shared/errors/error-message'
import { PLUGIN_THEME_MAX_BYTES } from '../artifacts/plugin-artifact-validation'
import { readContainedPluginArtifactText } from '../artifacts/plugin-contained-artifact'
import { PluginArtifactPackRegistry } from './plugin-artifact-pack-registry'
import type { PluginContentVerifier } from '../artifacts/plugin-content-integrity'
import type { ValidDiscoveredPlugin } from '../discovery/plugin-discovery'

async function readTheme<T>(
  plugin: ValidDiscoveredPlugin,
  contribution: PluginThemeContribution,
  kind: string,
  parse: (text: string) => T
): Promise<
  T & {
    id: `plugin:${string}`
    revision: string
    pluginKey: string
    pluginName: string
    label: string
  }
> {
  const text = await readContainedPluginArtifactText(
    plugin.rootDir,
    contribution.path,
    PLUGIN_THEME_MAX_BYTES
  )
  try {
    return {
      ...parse(text),
      id: `plugin:${plugin.pluginKey}/${contribution.id}`,
      revision: createHash('sha256').update(text).digest('hex').slice(0, 32),
      pluginKey: plugin.pluginKey,
      pluginName: plugin.manifest.name,
      label: contribution.title
    }
  } catch (error) {
    throw new Error(`${kind} "${contribution.id}" is invalid: ${errorMessage(error)}`)
  }
}

export function createPluginThemeRegistry(
  contentVerifier: PluginContentVerifier,
  overlay?: (entries: readonly PluginThemeRegistration[]) => readonly PluginThemeRegistration[]
) {
  return new PluginArtifactPackRegistry<PluginThemeContribution, PluginThemeRegistration>({
    contentVerifier,
    overlay,
    contributions: (plugin) => plugin.manifest.contributes.themes,
    load: async (plugin, contribution) => {
      const { parsePluginAppThemeArtifact } =
        await import('../../../shared/plugins/artifacts/plugin-theme-artifact')
      const { background, composerDecoration, ...theme } = await readTheme(
        plugin,
        contribution,
        'theme',
        parsePluginAppThemeArtifact
      )
      if (!background && !composerDecoration) {
        return theme
      }
      const { resolvePluginThemeBackground, resolvePluginComposerDecoration } =
        await import('./plugin-theme-background-image')
      const index = plugin.manifest.contributes.themes.indexOf(contribution)
      const [image, decoration] = await Promise.all([
        resolvePluginThemeBackground(plugin, index, background),
        resolvePluginComposerDecoration(plugin, index, composerDecoration)
      ])
      return {
        ...theme,
        ...(image ? { background: image } : {}),
        ...(decoration ? { composerDecoration: decoration } : {})
      }
    }
  })
}

export function createPluginTerminalThemeRegistry(
  contentVerifier: PluginContentVerifier,
  overlay?: (
    entries: readonly PluginTerminalThemeRegistration[]
  ) => readonly PluginTerminalThemeRegistration[]
) {
  return new PluginArtifactPackRegistry<PluginThemeContribution, PluginTerminalThemeRegistration>({
    contentVerifier,
    overlay,
    contributions: (plugin) => plugin.manifest.contributes.terminalThemes,
    load: async (plugin, contribution) => {
      const { parsePluginTerminalThemeArtifact } =
        await import('../../../shared/plugins/artifacts/plugin-terminal-theme-artifact')
      return readTheme(plugin, contribution, 'terminal theme', parsePluginTerminalThemeArtifact)
    }
  })
}
