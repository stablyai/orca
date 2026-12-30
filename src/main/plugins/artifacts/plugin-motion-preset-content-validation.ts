import type { PluginManifest } from '#shared/plugins/manifest/plugin-manifest'
import {
  PLUGIN_MOTION_ARTIFACT_PRESET_LIMIT,
  PLUGIN_MOTION_PRESET_MAX_BYTES,
  parsePluginMotionArtifact
} from '#shared/plugins/artifacts/plugin-motion-preset-artifact'
import { errorMessage } from '#shared/errors/error-message'
import { readContainedPluginArtifactText } from './plugin-contained-artifact'

export type PluginMotionPresetContentValidationResult = { ok: true } | { ok: false; error: string }

/**
 * The motion preset family as one set: each file must parse, combined presets stay within the
 * registry's limit, and no preset id repeats across files. Install and enablement reject the same
 * combination the registry would refuse, so a bad preset cannot withdraw the plugin's other content.
 */
export async function validatePluginMotionPresetContent(
  rootDir: string,
  manifest: PluginManifest
): Promise<PluginMotionPresetContentValidationResult> {
  const pathsById = new Map<string, string[]>()
  let count = 0
  for (const contribution of manifest.contributes.motionPresets) {
    let presets
    try {
      const text = await readContainedPluginArtifactText(
        rootDir,
        contribution.path,
        PLUGIN_MOTION_PRESET_MAX_BYTES
      )
      presets = parsePluginMotionArtifact(text).presets
    } catch (error) {
      return {
        ok: false,
        error: `motion preset "${contribution.id}" (${contribution.path}): ${errorMessage(error)}`
      }
    }
    count += presets.length
    for (const preset of presets) {
      const paths = pathsById.get(preset.id) ?? []
      paths.push(contribution.path)
      pathsById.set(preset.id, paths)
    }
  }
  if (count > PLUGIN_MOTION_ARTIFACT_PRESET_LIMIT) {
    return {
      ok: false,
      error: `a plugin may publish at most ${PLUGIN_MOTION_ARTIFACT_PRESET_LIMIT} motion presets (found ${count})`
    }
  }
  for (const [id, paths] of pathsById) {
    if (paths.length > 1) {
      return { ok: false, error: `duplicate motion preset id "${id}" (${paths.join(', ')})` }
    }
  }
  return { ok: true }
}
