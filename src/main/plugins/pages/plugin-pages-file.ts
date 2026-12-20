import type { PluginManifest } from '../../../shared/plugins/manifest/plugin-manifest'
import { PLUGIN_PANEL_ENTRY_MAX_BYTES } from '../../../shared/plugins/frames/plugin-frame-entry-limits'
import {
  isPluginPage,
  mergePluginPages,
  PLUGIN_PAGES_FILENAME,
  PLUGIN_PAGES_MAX_BYTES
} from '../../../shared/plugins/pages/plugin-pages'
import {
  readContainedPluginArtifactText,
  resolveContainedPluginArtifact
} from '../artifacts/plugin-contained-artifact'

const isMissing = (error: unknown): boolean =>
  error instanceof Error && 'code' in error && error.code === 'ENOENT'

const reasonOf = (error: unknown): string =>
  isMissing(error) ? 'missing' : error instanceof Error ? error.message : String(error)

/** The manifest with the pages `orca-pages.json` declares. Never fails the plugin: a page that
 *  cannot be shown is left out, since an Orca without pages would load the plugin as well. */
export async function readPluginPages<Manifest extends PluginManifest>(
  rootDir: string,
  manifest: Manifest
): Promise<{ manifest: Manifest; warnings: string[] }> {
  let text: string
  try {
    text = await readContainedPluginArtifactText(
      rootDir,
      PLUGIN_PAGES_FILENAME,
      PLUGIN_PAGES_MAX_BYTES
    )
  } catch (error) {
    return {
      manifest,
      warnings: isMissing(error) ? [] : [`${PLUGIN_PAGES_FILENAME} isn't used: ${reasonOf(error)}`]
    }
  }
  const merged = mergePluginPages(manifest, text)
  const { contributes } = merged.manifest
  const panels: typeof contributes.panels = []
  for (const panel of contributes.panels) {
    const problem = isPluginPage(panel)
      ? await resolveContainedPluginArtifact(rootDir, panel.entry, PLUGIN_PANEL_ENTRY_MAX_BYTES)
          .then(() => null)
          .catch(reasonOf)
      : null
    if (problem) {
      merged.warnings.push(
        `${PLUGIN_PAGES_FILENAME}: page "${panel.id}" is left out: ${panel.entry}: ${problem}`
      )
    } else {
      panels.push(panel)
    }
  }
  return {
    manifest: { ...merged.manifest, contributes: { ...contributes, panels } },
    warnings: merged.warnings
  }
}
