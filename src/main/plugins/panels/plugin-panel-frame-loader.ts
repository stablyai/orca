import {
  buildPluginPanelShellHtml,
  type PluginFrameSurface
} from '../../../shared/plugins/frames/plugin-panel-shell'
import { PLUGIN_PANEL_ENTRY_MAX_BYTES } from '../../../shared/plugins/frames/plugin-frame-entry-limits'
import type { PluginContentVerifier } from '../artifacts/plugin-content-integrity'
import { readContainedPluginArtifactText } from '../artifacts/plugin-contained-artifact'
import type { ValidDiscoveredPlugin } from '../discovery/plugin-discovery'
import type { PluginPanelSessionBinding } from './panel-lifetime/plugin-panel-sessions'

export type PluginFrameContributionKind = NonNullable<PluginPanelSessionBinding['contributionKind']>

export function findPluginFrameContribution(
  plugin: ValidDiscoveredPlugin,
  kind: PluginFrameContributionKind,
  id: string
): { entry: string; ui?: string; frame?: string } | null {
  const list =
    kind === 'panel'
      ? plugin.manifest.contributes.panels
      : kind === 'taskSource'
        ? plugin.manifest.contributes.taskSources
        : plugin.manifest.contributes.customEditors
  return list.find((entry) => entry.id === id) ?? null
}

export async function readPluginFrameShell(
  options: {
    resolveApprovedPlugin: (pluginKey: string) => ValidDiscoveredPlugin | null
    contentVerifier: Pick<PluginContentVerifier, 'verify'>
    log: (pluginKey: string) => (line: string) => void
  },
  plugin: ValidDiscoveredPlugin,
  entryPath: string | null,
  surface: PluginFrameSurface
): Promise<string | null> {
  const { pluginKey } = plugin
  const log = options.log(pluginKey)
  try {
    await options.contentVerifier.verify(plugin)
    const html = buildPluginPanelShellHtml(
      entryPath === null
        ? ''
        : await readContainedPluginArtifactText(
            plugin.rootDir,
            entryPath,
            PLUGIN_PANEL_ENTRY_MAX_BYTES
          ),
      surface
    )
    const current = options.resolveApprovedPlugin(pluginKey)
    if (current !== plugin || current.rootDir !== plugin.rootDir) {
      return null
    }
    return html
  } catch (error) {
    log(
      `${surface} entry ${entryPath} rejected: ${error instanceof Error ? error.message : String(error)}`
    )
    return null
  }
}
