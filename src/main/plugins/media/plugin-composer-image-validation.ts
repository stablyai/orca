import { errorMessage } from '../../../shared/errors/error-message'
import { pluginComposerDecorationSchema } from '../../../shared/plugins/artifacts/plugin-theme-composer-decoration'
import {
  PLUGIN_IMAGE_RULES,
  pluginImageRuleError
} from '../../../shared/plugins/images/plugin-image-fields'
import { readPluginImageHeader } from '../../../shared/plugins/images/plugin-image-format'
import { isPluginJsonObject } from '../../../shared/plugins/manifest/plugin-json-object'
import type { PluginManifest } from '../../../shared/plugins/manifest/plugin-manifest'
import { formatPluginSchemaIssues } from '../../../shared/plugins/manifest/plugin-schema-issues'
import {
  assertExactPathSpelling,
  PLUGIN_THEME_MAX_BYTES
} from '../artifacts/plugin-artifact-validation'
import {
  readContainedPluginArtifactBytes,
  readContainedPluginArtifactText
} from '../artifacts/plugin-contained-artifact'

async function composerImageError(rootDir: string, path: string): Promise<string | null> {
  try {
    const bytes = await readContainedPluginArtifactBytes(
      rootDir,
      path,
      PLUGIN_IMAGE_RULES['theme-composer'].maxBytes
    )
    await assertExactPathSpelling(rootDir, path)
    const info = readPluginImageHeader(bytes)
    return typeof info === 'string'
      ? info
      : pluginImageRuleError('theme-composer', info, bytes.byteLength)
  } catch (error) {
    return error instanceof Error && 'code' in error && error.code === 'ENOENT'
      ? 'file not found'
      : errorMessage(error)
  }
}

// The working folder also goes through strictPluginArtifactErrors. A release checks a separate tree.
export async function pluginComposerImageErrors(
  rootDir: string,
  manifest: PluginManifest,
  source: 'folder' | 'commit'
): Promise<string[]> {
  const errors: string[] = []
  for (const theme of manifest.contributes.themes) {
    const label = `contributes.themes "${theme.id}" (${theme.path})`
    try {
      const raw: unknown = JSON.parse(
        await readContainedPluginArtifactText(rootDir, theme.path, PLUGIN_THEME_MAX_BYTES)
      )
      if (!isPluginJsonObject(raw) || !('composerDecoration' in raw)) {
        continue
      }
      const art = pluginComposerDecorationSchema.safeParse(raw.composerDecoration)
      if (!art.success) {
        if (source === 'commit') {
          const detail = formatPluginSchemaIssues(art.error.issues, raw.composerDecoration)
          errors.push(`${label}: composerDecoration: ${detail}`)
        }
        continue
      }
      for (const path of new Set(Object.values(art.data))) {
        if (!path) {
          continue
        }
        const error = await composerImageError(rootDir, path)
        if (error) {
          errors.push(`${label}: ${path}: ${error}`)
        }
      }
    } catch (error) {
      // Invalid theme JSON has no usable art declaration. Folder validation reports the syntax error.
      if (!(error instanceof SyntaxError)) {
        errors.push(`${label}: ${errorMessage(error)}`)
      }
    }
  }
  return errors
}
