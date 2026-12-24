import { readdir } from 'node:fs/promises'
import { isFileMissing } from '../../../shared/errors/errno-code'
import { errorMessage } from '../../../shared/errors/error-message'
import type { PluginManifest } from '../../../shared/plugins/manifest/plugin-manifest'
import { PLUGIN_PANEL_ENTRY_MAX_BYTES } from '../../../shared/plugins/frames/plugin-frame-entry-limits'
import {
  mergePluginPages,
  PLUGIN_PAGES_FILENAME,
  PLUGIN_PAGES_MAX_BYTES
} from '../../../shared/plugins/pages/plugin-pages'
import {
  readContainedPluginArtifactText,
  resolveContainedPluginArtifact
} from '../artifacts/plugin-contained-artifact'
import { assertExactPathSpelling } from '../artifacts/plugin-path-spelling'

const reasonOf = (error: unknown): string =>
  isFileMissing(error) ? 'missing' : errorMessage(error)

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
      warnings: isFileMissing(error)
        ? []
        : [`${PLUGIN_PAGES_FILENAME} isn't used: ${reasonOf(error)}`]
    }
  }
  return mergePluginPages(manifest, text, async (entry) => {
    try {
      await resolveContainedPluginArtifact(rootDir, entry, PLUGIN_PANEL_ENTRY_MAX_BYTES)
      await assertExactPathSpelling(rootDir, entry, (dir) => readdir(dir))
      return null
    } catch (error) {
      return `${entry}: ${reasonOf(error)}`
    }
  })
}
