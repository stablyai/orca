import { createHash } from 'node:crypto'
import type { PluginMotionPresetContribution } from '../../../shared/plugins/contributions/plugin-motion-preset-contribution'
import {
  PLUGIN_MOTION_ARTIFACT_PRESET_LIMIT,
  PLUGIN_MOTION_PRESET_MAX_BYTES,
  parsePluginMotionArtifact,
  type PluginMotionPresetRegistration
} from '../../../shared/plugins/artifacts/plugin-motion-preset-artifact'
import { errorMessage } from '../../../shared/errors/error-message'
import { readContainedPluginArtifactText } from '../artifacts/plugin-contained-artifact'
import { PluginArtifactPackRegistry } from './plugin-artifact-pack-registry'
import type { PluginContentVerifier } from '../artifacts/plugin-content-integrity'
import type { ValidDiscoveredPlugin } from '../discovery/plugin-discovery'

async function loadMotionPresets(
  plugin: ValidDiscoveredPlugin,
  contribution: PluginMotionPresetContribution
): Promise<PluginMotionPresetRegistration[] | null> {
  const text = await readContainedPluginArtifactText(
    plugin.rootDir,
    contribution.path,
    PLUGIN_MOTION_PRESET_MAX_BYTES
  )
  let presets
  try {
    presets = parsePluginMotionArtifact(text).presets
  } catch (error) {
    throw new Error(`motion preset "${contribution.id}" is invalid: ${errorMessage(error)}`)
  }
  if (presets.length === 0) {
    return null
  }
  const revision = createHash('sha256').update(text).digest('hex').slice(0, 32)
  return presets.map((preset) => ({
    id: `plugin:${plugin.pluginKey}/${preset.id}`,
    pluginKey: plugin.pluginKey,
    pluginName: plugin.manifest.name,
    label: preset.title,
    revision,
    targets: preset.targets,
    events: preset.events
  }))
}

export function createPluginMotionPresetRegistry(contentVerifier: PluginContentVerifier) {
  return new PluginArtifactPackRegistry<
    PluginMotionPresetContribution,
    PluginMotionPresetRegistration
  >({
    contentVerifier,
    contributions: (plugin) => plugin.manifest.contributes.motionPresets,
    load: loadMotionPresets,
    validateEntries: (_plugin, entries) => {
      if (entries.length > PLUGIN_MOTION_ARTIFACT_PRESET_LIMIT) {
        throw new Error(
          `a plugin may publish at most ${PLUGIN_MOTION_ARTIFACT_PRESET_LIMIT} motion presets`
        )
      }
      const seen = new Set<string>()
      for (const entry of entries) {
        if (seen.has(entry.id)) {
          throw new Error(`duplicate motion preset id "${entry.id}"`)
        }
        seen.add(entry.id)
      }
    }
  })
}
